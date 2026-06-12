// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ProposeFix } from './propose-fix'
import type { DiffCardPayload } from '#/workbench'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const proposed: DiffCardPayload = {
  kind: 'proposed',
  clauseRef: '§1.2 Claim acknowledgement',
  diff: {
    artifactId: 'acme-first-party-claims-sop',
    rowId: 'ack-timeline',
    before: {
      clauseText:
        'We acknowledge receipt of a claim within 20 calendar days of notice.',
      status: 'conflict',
    },
    after: {
      clauseText:
        'We acknowledge receipt of a claim within 15 calendar days of notice.',
      status: 'conforms',
    },
    citations: [
      {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section: '2695.5',
        subsectionPath: ['e', '1'],
      },
    ],
    rationale: '10 CCR § 2695.5(e)(1) allows at most 15 calendar days.',
  },
  textDiff: [
    { type: 'del', text: '20' },
    { type: 'ins', text: '15' },
  ],
  citations: [
    { citation: '10 CCR § 2695.5(e)(1)', sourceUrl: 'https://law.test/2695.5' },
  ],
  lawPassages: [],
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const renderFix = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProposeFix
        artifactId="acme-first-party-claims-sop"
        rowId="ack-timeline"
      />
    </QueryClientProvider>,
  )

const propose = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Propose fix' }))

describe('ProposeFix', () => {
  it('posts the row target and renders the diff card', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(proposed))
    vi.stubGlobal('fetch', fetchMock)
    renderFix()
    propose()
    expect(await screen.findByText(/§1\.2 Claim acknowledgement/)).toBeDefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/propose',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          artifactId: 'acme-first-party-claims-sop',
          rowId: 'ack-timeline',
        }),
      }),
    )
  })

  it('accept posts the diff and shows the written confirmation', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(proposed))
      .mockResolvedValueOnce(
        jsonResponse({
          decision: 'accept',
          applied: true,
          row: {
            rowId: 'ack-timeline',
            clauseRef: '§1.2 Claim acknowledgement',
            clauseText: proposed.diff.after.clauseText,
            status: 'conforms',
          },
        }),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderFix()
    propose()
    fireEvent.click(await screen.findByRole('button', { name: /accept/i }))
    expect(await screen.findByText(/written to the register/i)).toBeDefined()
    expect(screen.getByText(proposed.diff.after.clauseText)).toBeDefined()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/decide',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ decision: 'accept', diff: proposed.diff }),
      }),
    )
  })

  it('reject posts the diff and confirms nothing was written', async () => {
    const rejectAudit = {
      id: 'aud-rej-1',
      decision: 'reject' as const,
      applied: false,
      createdAt: '2026-06-12T13:58:00.000Z',
      diff: proposed.diff,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(proposed))
      .mockResolvedValueOnce(
        jsonResponse({
          decision: 'reject',
          applied: false,
          audit: rejectAudit,
        }),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderFix()
    propose()
    fireEvent.click(await screen.findByRole('button', { name: /^reject/i }))
    expect(
      await screen.findByText(/rejected — nothing was written/i),
    ).toBeDefined()
    expect(fetchMock).toHaveBeenLastCalledWith(
      '/api/decide',
      expect.objectContaining({
        body: JSON.stringify({ decision: 'reject', diff: proposed.diff }),
      }),
    )
  })

  it('renders a first-class note when the agent returns no_proposal', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ kind: 'no_proposal', reason: 'unchanged' }),
        ),
    )
    renderFix()
    propose()
    expect(
      await screen.findByText(/couldn.t draft a usable revision/i),
    ).toBeDefined()
    expect(screen.getByRole('button', { name: /try again/i })).toBeDefined()
  })

  it('surfaces a propose error with a retry', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          jsonResponse({ error: 'Unknown register row.' }, 404),
        ),
    )
    renderFix()
    propose()
    expect(await screen.findByText('Unknown register row.')).toBeDefined()
    expect(screen.getByRole('button', { name: /try again/i })).toBeDefined()
  })

  it('surfaces a stale-accept conflict with a "Proposal outdated" title', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(proposed))
      .mockResolvedValueOnce(
        jsonResponse(
          { error: 'The clause changed since this proposal was drafted.' },
          409,
        ),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderFix()
    propose()
    fireEvent.click(await screen.findByRole('button', { name: /accept/i }))
    expect(await screen.findByText(/proposal outdated/i)).toBeDefined()
    expect(
      screen.getByText(/clause changed since this proposal/i),
    ).toBeDefined()
    expect(
      screen.getByRole('button', { name: /propose a fresh fix/i }),
    ).toBeDefined()
  })

  it('surfaces a generic decide error with a "Decision not recorded" title', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(proposed))
      .mockResolvedValueOnce(
        jsonResponse({ error: 'Recording the decision failed.' }, 500),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderFix()
    propose()
    fireEvent.click(await screen.findByRole('button', { name: /accept/i }))
    expect(await screen.findByText(/decision not recorded/i)).toBeDefined()
    expect(screen.getByText(/Recording the decision failed/i)).toBeDefined()
  })

  it('prepends the returned audit record into the row trail cache on accept', async () => {
    const audit = {
      id: 'aud-1',
      decision: 'accept' as const,
      applied: true,
      createdAt: '2026-06-12T14:03:00.000Z',
      diff: proposed.diff,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(proposed))
      .mockResolvedValueOnce(
        jsonResponse({
          decision: 'accept',
          applied: true,
          row: {
            rowId: 'ack-timeline',
            clauseRef: '§1.2 Claim acknowledgement',
            clauseText: proposed.diff.after.clauseText,
            status: 'conforms',
          },
          audit,
        }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <ProposeFix
          artifactId="acme-first-party-claims-sop"
          rowId="ack-timeline"
        />
      </QueryClientProvider>,
    )
    propose()
    fireEvent.click(await screen.findByRole('button', { name: /accept/i }))
    await screen.findByText(/written to the register/i)
    expect(
      client.getQueryData([
        'audit',
        'acme-first-party-claims-sop',
        'ack-timeline',
      ]),
    ).toEqual([audit])
  })

  it('prepends the returned audit record into the row trail cache on reject', async () => {
    const audit = {
      id: 'aud-rej-1',
      decision: 'reject' as const,
      applied: false,
      createdAt: '2026-06-12T13:58:00.000Z',
      diff: proposed.diff,
    }
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(proposed))
      .mockResolvedValueOnce(
        jsonResponse({ decision: 'reject', applied: false, audit }),
      )
    vi.stubGlobal('fetch', fetchMock)
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <ProposeFix
          artifactId="acme-first-party-claims-sop"
          rowId="ack-timeline"
        />
      </QueryClientProvider>,
    )
    propose()
    fireEvent.click(await screen.findByRole('button', { name: /^reject/i }))
    await screen.findByText(/rejected — nothing was written/i)
    expect(
      client.getQueryData([
        'audit',
        'acme-first-party-claims-sop',
        'ack-timeline',
      ]),
    ).toEqual([audit])
  })
})

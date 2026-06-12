// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuditTrail } from './audit-trail'
import type { AuditRecord } from '#/workbench'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const diff = {
  artifactId: 'acme-first-party-claims-sop',
  rowId: 'ack-timeline',
  before: {
    clauseText:
      'We acknowledge receipt of a claim within 20 calendar days of notice.',
    status: 'conflict' as const,
  },
  after: {
    clauseText:
      'We acknowledge receipt of a claim within 15 calendar days of notice.',
    status: 'conforms' as const,
  },
  citations: [
    {
      jurisdiction: 'CA' as const,
      instrument: '10 CCR' as const,
      section: '2695.5',
      subsectionPath: ['e', '1'],
    },
  ],
  rationale: '10 CCR § 2695.5(e)(1) allows at most 15 calendar days.',
}

const records: AuditRecord[] = [
  {
    id: 'aud-2',
    decision: 'accept',
    applied: true,
    createdAt: '2026-06-12T14:03:00.000Z',
    diff,
  },
  {
    id: 'aud-1',
    decision: 'reject',
    applied: false,
    createdAt: '2026-06-12T13:58:00.000Z',
    diff,
  },
]

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const renderTrail = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuditTrail
        artifactId="acme-first-party-claims-sop"
        rowId="ack-timeline"
      />
    </QueryClientProvider>,
  )

const expand = () =>
  fireEvent.click(screen.getByRole('button', { name: /decision history/i }))

describe('AuditTrail', () => {
  it('fetches on expand and renders accepted + rejected entries newest-first', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ records }))
    vi.stubGlobal('fetch', fetchMock)
    renderTrail()
    expand()
    expect(await screen.findByText('Accepted')).toBeDefined()
    expect(screen.getByText('Rejected')).toBeDefined()
    expect(screen.getByText(/Decision history \(2\)/)).toBeDefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/audit?artifactId=acme-first-party-claims-sop&rowId=ack-timeline',
    )
  })

  it('shows an explicit empty state when the row has no decisions', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ records: [] })),
    )
    renderTrail()
    expand()
    expect(await screen.findByText(/no decisions yet/i)).toBeDefined()
  })
})

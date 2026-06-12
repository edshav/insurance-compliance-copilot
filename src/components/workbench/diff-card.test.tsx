// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DiffCard } from './diff-card'
import type { DiffCardPayload } from '#/workbench'

afterEach(cleanup)

const payload: DiffCardPayload = {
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
    { type: 'same', text: 'We acknowledge receipt of a claim within' },
    { type: 'del', text: '20' },
    { type: 'ins', text: '15' },
    { type: 'same', text: 'calendar days of notice.' },
  ],
  citations: [
    {
      citation: '10 CCR § 2695.5(e)(1)',
      sourceUrl: 'https://law.test/2695.5',
    },
  ],
  lawPassages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: 'Duties Upon Receipt of Communications',
      text: 'in no event more than fifteen (15) calendar days later',
      sourceUrl: 'https://law.test/2695.5',
    },
  ],
}

const renderCard = (over: Partial<Parameters<typeof DiffCard>[0]> = {}) =>
  render(
    <DiffCard
      payload={payload}
      onAccept={over.onAccept ?? vi.fn()}
      onReject={over.onReject ?? vi.fn()}
      deciding={over.deciding ?? false}
    />,
  )

describe('DiffCard', () => {
  it('renders the clause ref and the status transition', () => {
    renderCard()
    expect(screen.getByText(/§1\.2 Claim acknowledgement/)).toBeDefined()
    expect(screen.getByText('Conflict')).toBeDefined()
    expect(screen.getByText('Conforms')).toBeDefined()
  })

  it('renders deletions as <del> and insertions as <ins>', () => {
    const { container } = renderCard()
    expect(container.querySelector('del')?.textContent).toBe('20')
    expect(container.querySelector('ins')?.textContent).toBe('15')
  })

  it('shows the rationale and the law source link', () => {
    renderCard()
    expect(screen.getByText(/allows at most 15 calendar days/)).toBeDefined()
    const link = screen.getByRole('link', {
      name: /10 CCR § 2695\.5\(e\)\(1\)/,
    })
    expect(link.getAttribute('href')).toBe('https://law.test/2695.5')
  })

  it('expands to the law passage text', () => {
    renderCard()
    fireEvent.click(screen.getByRole('button', { name: /law text/i }))
    expect(
      screen.getByText(/in no event more than fifteen \(15\) calendar days/),
    ).toBeDefined()
  })

  it('fires onAccept and onReject', () => {
    const onAccept = vi.fn()
    const onReject = vi.fn()
    renderCard({ onAccept, onReject })
    fireEvent.click(screen.getByRole('button', { name: /accept/i }))
    expect(onAccept).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByRole('button', { name: /reject/i }))
    expect(onReject).toHaveBeenCalledTimes(1)
  })

  it('disables both buttons while deciding', () => {
    renderCard({ deciding: true })
    expect(
      (screen.getByRole('button', { name: /accept/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('button', { name: /reject/i }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
  })
})

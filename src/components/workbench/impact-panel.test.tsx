// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ImpactPanel } from './impact-panel'
import type { ImpactRow } from '#/workbench'

afterEach(cleanup)

// ProposeFix (rendered under conflict rows) uses TanStack Query mutations.
const renderPanel = (impact: ImpactRow[]) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ImpactPanel artifactId="acme-first-party-claims-sop" impact={impact} />
    </QueryClientProvider>,
  )

const rows: ImpactRow[] = [
  {
    rowId: 'ack-timeline',
    clauseRef: '§1.2 Claim acknowledgement',
    clauseText: 'We acknowledge receipt within 20 calendar days.',
    status: 'conflict',
    matches: [
      {
        claimCitation: '10 CCR § 2695.5(e)(1)',
        controllingCitation: '10 CCR § 2695.5(e)(1)',
        precision: 'exact',
      },
    ],
  },
  {
    rowId: 'comms',
    clauseRef: '§1.4 Communication response',
    clauseText: 'We respond within 15 calendar days.',
    status: 'conforms',
    matches: [
      {
        claimCitation: '10 CCR § 2695.5',
        controllingCitation: '10 CCR § 2695.5(e)(2)',
        precision: 'claim-broader',
      },
    ],
  },
]

describe('ImpactPanel', () => {
  it('renders an explicit empty state', () => {
    renderPanel([])
    expect(
      screen.getByText('No register clauses are mapped to the cited sections.'),
    ).toBeDefined()
  })

  it('renders clause, status badge, and match lines', () => {
    renderPanel(rows)
    expect(screen.getByText('§1.2 Claim acknowledgement')).toBeDefined()
    expect(screen.getByText('Conflict')).toBeDefined()
    expect(screen.getByText('Conforms')).toBeDefined()
    expect(screen.getByText(/10 CCR § 2695\.5\(e\)\(1\).*exact/)).toBeDefined()
    expect(screen.getByText(/cited law is broader/)).toBeDefined()
  })

  it('offers a proposed fix only on conflict rows', () => {
    renderPanel(rows)
    expect(screen.getAllByRole('button', { name: 'Propose fix' })).toHaveLength(
      1,
    )
  })
})

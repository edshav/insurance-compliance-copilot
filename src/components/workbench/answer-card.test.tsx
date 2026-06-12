// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AnswerCard } from './answer-card'
import type { AnswerCardPayload } from '#/workbench'

afterEach(cleanup)

const payload: Extract<AnswerCardPayload, { kind: 'answered' }> = {
  kind: 'answered',
  question: 'How fast must we acknowledge?',
  answer: 'Acknowledge within 15 days.',
  claims: [
    {
      text: 'Acknowledge within 15 days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'fifteen days',
      chunkId: 'c1',
    },
  ],
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'acknowledge within fifteen days',
      sourceUrl: 'https://law.test/c1',
    },
  ],
  impact: [],
  artifactId: 'acme-first-party-claims-sop',
  route: { complexity: 'complex', signals: ['comparison'], iterations: 2 },
}

describe('AnswerCard', () => {
  it('renders question, answer, claims, route badge, and impact empty state', () => {
    render(<AnswerCard payload={payload} />)
    expect(screen.getByText(/How fast must we acknowledge\?/)).toBeDefined()
    expect(
      screen.getByText('Acknowledge within 15 days.', { selector: 'p' }),
    ).toBeDefined()
    expect(screen.getByText('10 CCR § 2695.5(e)(1)')).toBeDefined()
    expect(
      screen.getByText(/path: complex · comparison · 2 rounds/),
    ).toBeDefined()
    expect(
      screen.getByText('No register clauses are mapped to the cited sections.'),
    ).toBeDefined()
  })

  it('degrades per-claim when a claim chunkId has no matching passage', () => {
    const orphan: Extract<AnswerCardPayload, { kind: 'answered' }> = {
      ...payload,
      answer: 'Summary answer.',
      claims: [
        {
          ...payload.claims[0],
          text: 'Orphan claim with no passage.',
          chunkId: 'missing',
        },
      ],
      passages: [],
    }
    render(<AnswerCard payload={orphan} />)
    // the claim is still rendered (never dropped) via the no-passage fallback…
    expect(screen.getByText('Orphan claim with no passage.')).toBeDefined()
    // …and that fallback is NOT a collapsible (no expand button on the card)
    expect(screen.queryByRole('button')).toBeNull()
  })
})

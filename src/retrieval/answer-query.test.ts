// src/retrieval/answer-query.test.ts
import { describe, expect, it } from 'vitest'
import type { GroundedAnswer } from './generate/types'
import { formatAnswer, formatRoute } from './answer-query'

describe('formatAnswer', () => {
  it('renders a refusal with its reason and detail', () => {
    expect(
      formatAnswer({
        kind: 'refused',
        reason: 'model_refused',
        detail: 'no support',
      }),
    ).toBe('REFUSED [model_refused]: no support')
  })
  it('renders a refusal with no detail', () => {
    expect(formatAnswer({ kind: 'refused', reason: 'no_retrieval' })).toBe(
      'REFUSED [no_retrieval]',
    )
  })
  it('renders an answer followed by numbered citations + quotes', () => {
    const ans: GroundedAnswer = {
      kind: 'answered',
      answer: 'Respond within 15 days.',
      claims: [
        {
          text: 'Respond within 15 days.',
          citation: '10 CCR § 2695.5(e)(1)',
          quote: 'within fifteen calendar days',
          chunkId: 'c1',
        },
      ],
    }
    expect(formatAnswer(ans)).toBe(
      'Respond within 15 days.\n\nCitations:\n  [1] 10 CCR § 2695.5(e)(1) — "within fifteen calendar days"',
    )
  })
})

describe('formatRoute', () => {
  it('renders the cheap path with no signals', () => {
    expect(formatRoute({ complexity: 'cheap', signals: [] }, 1)).toBe(
      'path=cheap iterations=1',
    )
  })

  it('renders the complex path with its signals', () => {
    expect(
      formatRoute(
        { complexity: 'complex', signals: ['multiple-sections', 'comparison'] },
        2,
      ),
    ).toBe('path=complex (signals: multiple-sections, comparison) iterations=2')
  })
})

import { describe, expect, it } from 'vitest'
import type { Scorecard } from './score'
import { formatScorecardSummary } from './eval-scorecard'

describe('formatScorecardSummary', () => {
  it('renders the three layers on one line', () => {
    const card = {
      retrieval: { citationRecall: 0.8, citationMrr: 0.7 },
      generation: {
        citationValidity: 0.5,
        citationAccuracy: 0.6,
        factFaithfulness: 0.9,
        semanticFaithfulness: 1,
      },
      refusal: { precision: 1, recall: 0.5 },
      counts: {
        answerable: 32,
        noAnswer: 12,
        answered: 10,
        refused: 34,
        overRefused: 22,
        shouldHaveRefused: 0,
      },
      judge: 'fake-judge',
      items: [],
    } satisfies Scorecard
    const s = formatScorecardSummary(card)
    expect(s).toMatch(/retrieval.*0\.80/)
    expect(s).toMatch(/over-refused 22/)
  })
})

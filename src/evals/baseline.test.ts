import { describe, expect, it } from 'vitest'
import type { Scorecard } from './score'
import { computeDelta, projectAnswer } from './baseline'

describe('projectAnswer', () => {
  it('flattens an answered GroundedAnswer to {kind, text, claims}', () => {
    const out = projectAnswer({
      kind: 'answered',
      answer: 'a',
      claims: [{ text: 'a', citation: 'c', quote: 'q', chunkId: 'k' }],
    })
    expect(out).toEqual({
      kind: 'answered',
      text: 'a',
      claims: [{ text: 'a', citation: 'c', quote: 'q', chunkId: 'k' }],
    })
  })

  it('passes a refusal through with reason + detail', () => {
    expect(
      projectAnswer({ kind: 'refused', reason: 'no_verified_claims' }),
    ).toEqual({
      kind: 'refused',
      reason: 'no_verified_claims',
      detail: undefined,
    })
  })
})

describe('computeDelta', () => {
  it('subtracts naive from full per metric', () => {
    const card = (recall: number, span: number, prec: number): Scorecard => ({
      retrieval: { citationRecall: recall, citationMrr: recall },
      generation: {
        citationValidity: span,
        citationAccuracy: span,
        factFaithfulness: span,
        semanticFaithfulness: span,
      },
      refusal: { precision: prec, recall: prec },
      counts: {
        answerable: 1,
        noAnswer: 0,
        answered: 1,
        refused: 0,
        overRefused: 0,
        shouldHaveRefused: 0,
      },
      judge: 'fake-judge',
      items: [],
    })
    const d = computeDelta(card(0.9, 0.8, 1), card(0.5, 0.4, 1))
    expect(d.retrieval.citationRecall).toBeCloseTo(0.4)
    expect(d.generation.citationValidity).toBeCloseTo(0.4)
    expect(d.refusal.precision).toBeCloseTo(0)
  })
})

import { describe, expect, it } from 'vitest'
import { acmeRegister } from '#/artifact'
import type { AgenticResult, CitedPassage } from '#/retrieval'
import { buildAnswerResult } from './assemble'

const passage = (chunkId: string, citation: string): CitedPassage => ({
  chunkId,
  citation,
  heading: 'Duties upon receipt of communications',
  text: `passage body for ${chunkId}`,
  rerankScore: 1,
  sourceUrl: `https://law.test/${chunkId}`,
})

const answered = (overrides: Partial<AgenticResult> = {}): AgenticResult => ({
  answer: {
    kind: 'answered',
    answer: 'Acknowledge within 15 days.',
    claims: [
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'passage body for c1',
        chunkId: 'c1',
      },
    ],
  },
  passages: [passage('c1', '10 CCR § 2695.5(e)(1)')],
  route: { complexity: 'cheap', signals: [] },
  iterations: 1,
  ...overrides,
})

describe('buildAnswerResult', () => {
  it('assembles the answered card: claims, passages (no rerankScore), route, question', () => {
    const out = buildAnswerResult('the question', answered(), acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    expect(out.question).toBe('the question')
    expect(out.answer).toBe('Acknowledge within 15 days.')
    expect(out.claims).toEqual([
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'passage body for c1',
        chunkId: 'c1',
      },
    ])
    expect(out.passages).toEqual([
      {
        chunkId: 'c1',
        citation: '10 CCR § 2695.5(e)(1)',
        heading: 'Duties upon receipt of communications',
        text: 'passage body for c1',
        sourceUrl: 'https://law.test/c1',
      },
    ])
    expect(out.route).toEqual({
      complexity: 'cheap',
      signals: [],
      iterations: 1,
    })
    // The propose target: the register the impact rows belong to.
    expect(out.artifactId).toBe(acmeRegister.artifactId)
  })

  it('computes impact against the register (the seed maps 2695.5(e)(1) to ack-timeline)', () => {
    const out = buildAnswerResult('q', answered(), acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    expect(out.impact.map((r) => r.rowId)).toContain('ack-timeline')
  })

  it('dedupes repeated claim citations before matching', () => {
    const result = answered()
    if (result.answer.kind !== 'answered') throw new Error('fixture')
    result.answer.claims = [
      result.answer.claims[0],
      { ...result.answer.claims[0], text: 'Second claim, same citation.' },
    ]
    const out = buildAnswerResult('q', result, acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    const ack = out.impact.find((r) => r.rowId === 'ack-timeline')
    expect(ack?.matches).toHaveLength(1)
  })

  it('skips an unparseable claim citation instead of throwing', () => {
    const result = answered()
    if (result.answer.kind !== 'answered') throw new Error('fixture')
    result.answer.claims = [{ ...result.answer.claims[0], citation: 'garbage' }]
    const out = buildAnswerResult('q', result, acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    expect(out.impact).toEqual([])
  })

  it('assembles the refused card with reason, detail, and route', () => {
    const refused: AgenticResult = {
      answer: { kind: 'refused', reason: 'no_verified_claims', detail: 'd' },
      passages: [],
      route: { complexity: 'complex', signals: ['comparison'] },
      iterations: 2,
    }
    const out = buildAnswerResult('q', refused, acmeRegister)
    expect(out).toEqual({
      kind: 'refused',
      question: 'q',
      reason: 'no_verified_claims',
      detail: 'd',
      route: { complexity: 'complex', signals: ['comparison'], iterations: 2 },
    })
  })
})

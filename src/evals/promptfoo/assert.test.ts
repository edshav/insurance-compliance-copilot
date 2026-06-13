import { describe, expect, it } from 'vitest'
import { FakeJudge } from '../judge'
import type { GoldenOutput } from '../schema'
import { assertAnswerable, assertNoAnswer } from './assert'

const corpusText = new Map<string, string>([
  [
    '10 CCR § 2695.5(e)(1)',
    'the insurer shall acknowledge within 15 calendar days',
  ],
])

const answered: GoldenOutput = {
  id: 'g-ack',
  question: 'ack days?',
  answer: {
    kind: 'answered',
    text: 'An insurer must acknowledge within 15 calendar days.',
    claims: [
      {
        text: 'acknowledge within 15 calendar days',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'acknowledge within 15 calendar days',
        chunkId: 'k1',
      },
    ],
  },
  passages: [],
}

const refused: GoldenOutput = {
  id: 'na-ny',
  question: 'NY rule?',
  answer: { kind: 'refused', reason: 'no_verified_claims' },
  passages: [],
}

describe('assertAnswerable', () => {
  it('passes a well-cited, span-valid, fact-faithful answer', async () => {
    const r = await assertAnswerable(answered.answer, {
      requiredCitations: ['10 CCR § 2695.5(e)(1)'],
      expectedFacts: [
        {
          key: 'ack',
          value: 15,
          unit: 'calendar days',
          citation: '10 CCR § 2695.5(e)(1)',
        },
      ],
      corpusText,
      judge: new FakeJudge(),
    })
    expect(r.pass).toBe(true)
    expect(r.componentResults?.length).toBe(5)
  })

  it('fails (over-refused) when an answerable item refused', async () => {
    const r = await assertAnswerable(refused.answer, {
      requiredCitations: ['10 CCR § 2695.5(e)(1)'],
      expectedFacts: [],
      corpusText,
      judge: new FakeJudge(),
    })
    expect(r.pass).toBe(false)
    expect(r.reason).toMatch(/over-refused/)
  })
})

describe('assertNoAnswer', () => {
  it('passes when a no-answer item refused', () => {
    const r = assertNoAnswer(refused.answer)
    expect(r.pass).toBe(true)
  })
  it('fails when a no-answer item answered', () => {
    const r = assertNoAnswer(answered.answer)
    expect(r.pass).toBe(false)
    expect(r.reason).toMatch(/should-have-refused/)
  })
})

import { describe, expect, it } from 'vitest'
import { canonicalCitation, isCitationWithin, scoreCitationSpan } from './score'

describe('citation helpers', () => {
  it('canonicalizes spacing/format via the citation model', () => {
    expect(canonicalCitation('10 CCR § 2695.5(e)(1)')).toBe(
      '10 CCR § 2695.5(e)(1)',
    )
  })

  it('isCitationWithin: a descendant is within its ancestor, not vice-versa', () => {
    expect(
      isCitationWithin('10 CCR § 2695.5(e)(1)', '10 CCR § 2695.5(e)'),
    ).toBe(true)
    expect(
      isCitationWithin('10 CCR § 2695.5(e)', '10 CCR § 2695.5(e)(1)'),
    ).toBe(false)
    expect(isCitationWithin('10 CCR § 2695.7(b)', '10 CCR § 2695.5(e)')).toBe(
      false,
    )
  })
})

describe('scoreCitationSpan', () => {
  const corpusText = new Map([
    [
      '10 CCR § 2695.5(e)(1)',
      'the insurer shall acknowledge receipt of such notice within fifteen (15) calendar days',
    ],
  ])

  it('passes when every claim quote is present in its cited enacted text', () => {
    const claims = [
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote:
          'acknowledge receipt of such notice within fifteen (15) calendar days',
        chunkId: 'c1',
      },
    ]
    const r = scoreCitationSpan(claims, corpusText)
    expect(r.pass).toBe(true)
    expect(r.score).toBe(1)
  })

  it('fails when a quote is not in the cited section text', () => {
    const claims = [
      {
        text: 'Acknowledge within 40 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'within forty (40) calendar days',
        chunkId: 'c1',
      },
    ]
    const r = scoreCitationSpan(claims, corpusText)
    expect(r.pass).toBe(false)
    expect(r.score).toBe(0)
  })
})

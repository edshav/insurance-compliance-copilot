import { describe, expect, it } from 'vitest'
import { canonicalCitation, isCitationWithin } from './score'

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

import { describe, expect, it } from 'vitest'
import { classifyMarker } from './markers'

describe('classifyMarker', () => {
  it('classifies a lowercase-letter subdivision', () => {
    expect(classifyMarker('(h) text here')).toEqual({
      token: 'h',
      label: '(h)',
      kind: 'alpha-lower',
      rank: 1,
      rest: 'text here',
    })
  })
  it('classifies a numeric paragraph', () => {
    expect(classifyMarker('(12) text')).toEqual({
      token: '12',
      label: '(12)',
      kind: 'numeric',
      rank: 2,
      rest: 'text',
    })
  })
  it('classifies an uppercase subparagraph', () => {
    expect(classifyMarker('(A) text')).toEqual({
      token: 'A',
      label: '(A)',
      kind: 'alpha-upper',
      rank: 3,
      rest: 'text',
    })
  })
  it('returns null for a plain text line', () => {
    expect(classifyMarker('This is body text.')).toBeNull()
  })
  it('throws loudly on an unrecognized marker-like token', () => {
    expect(() => classifyMarker('(ii) roman clause')).toThrow(
      /Unrecognized subsection marker/,
    )
  })
})

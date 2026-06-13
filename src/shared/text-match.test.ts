import { describe, expect, it } from 'vitest'
import { locateSpan, normalize, normalizeWithMap } from './text-match'

describe('normalize', () => {
  it('lower-cases, folds curly quotes/dashes, collapses whitespace, trims', () => {
    expect(normalize('  The "Insurer"—A  ')).toBe("the 'insurer'-a")
  })
})

describe('locateSpan', () => {
  it('returns SOURCE offsets that slice back to the original substring', () => {
    const src = 'Within  fifteen (15) calendar   days.'
    const hay = normalizeWithMap(src)
    const span = locateSpan(hay, normalize('fifteen (15) calendar days'))
    expect(span).not.toBeNull()
    // Offsets index the ORIGINAL string (collapsed whitespace preserved).
    expect(src.slice(span!.start, span!.end)).toBe(
      'fifteen (15) calendar   days',
    )
  })

  it('returns null for an absent needle and an empty needle', () => {
    const hay = normalizeWithMap('alpha beta')
    expect(locateSpan(hay, normalize('gamma'))).toBeNull()
    expect(locateSpan(hay, '')).toBeNull()
  })
})

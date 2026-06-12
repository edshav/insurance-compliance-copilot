import { describe, expect, it } from 'vitest'
import { clauseDiffSchema } from './diff'

// A well-formed accepted-shape diff: conflict text revised, status carried to
// conforms, grounded in the row's controlling citation.
const validDiff = {
  artifactId: 'test-sop',
  rowId: 'r1',
  before: {
    clauseText: 'We acknowledge a claim within 20 calendar days.',
    status: 'conflict',
  },
  after: {
    clauseText: 'We acknowledge a claim within 15 calendar days.',
    status: 'conforms',
  },
  citations: [
    {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.5',
      subsectionPath: ['e', '1'],
    },
  ],
  rationale: '10 CCR § 2695.5(e)(1) requires acknowledgment within 15 days.',
}

describe('clauseDiffSchema', () => {
  it('accepts a well-formed diff', () => {
    expect(clauseDiffSchema.safeParse(validDiff).success).toBe(true)
  })

  it('rejects a diff whose clauseText is unchanged', () => {
    const unchanged = {
      ...validDiff,
      after: { ...validDiff.after, clauseText: validDiff.before.clauseText },
    }
    expect(clauseDiffSchema.safeParse(unchanged).success).toBe(false)
  })

  it('rejects an assessed after-status with zero citations', () => {
    expect(
      clauseDiffSchema.safeParse({ ...validDiff, citations: [] }).success,
    ).toBe(false)
  })

  it('accepts a not_assessed after-status with zero citations', () => {
    const reset = {
      ...validDiff,
      after: { ...validDiff.after, status: 'not_assessed' },
      citations: [],
    }
    expect(clauseDiffSchema.safeParse(reset).success).toBe(true)
  })

  it('rejects an empty rationale', () => {
    expect(
      clauseDiffSchema.safeParse({ ...validDiff, rationale: '' }).success,
    ).toBe(false)
  })

  it('rejects an empty after clauseText', () => {
    const empty = {
      ...validDiff,
      after: { ...validDiff.after, clauseText: '' },
    }
    expect(clauseDiffSchema.safeParse(empty).success).toBe(false)
  })

  it('rejects an unknown status', () => {
    const bad = {
      ...validDiff,
      after: { ...validDiff.after, status: 'maybe' },
    }
    expect(clauseDiffSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects a whitespace-only after clauseText', () => {
    expect(
      clauseDiffSchema.safeParse({
        ...validDiff,
        after: { ...validDiff.after, clauseText: '   ' },
      }).success,
    ).toBe(false)
  })

  it('rejects an after clauseText exceeding 800 chars', () => {
    expect(
      clauseDiffSchema.safeParse({
        ...validDiff,
        after: { ...validDiff.after, clauseText: 'a'.repeat(801) },
      }).success,
    ).toBe(false)
  })

  it('rejects a diff whose clauseText differs only in internal whitespace', () => {
    const doubleSpace = {
      ...validDiff,
      after: {
        ...validDiff.after,
        // Same words as before but with an extra internal space.
        clauseText: validDiff.before.clauseText.replace(' ', '  '),
      },
    }
    expect(clauseDiffSchema.safeParse(doubleSpace).success).toBe(false)
  })

  it('trims leading/trailing whitespace from clauseText before comparing', () => {
    // A genuine word change with incidental surrounding whitespace must be
    // accepted (not blocked as 'unchanged').
    const padded = {
      ...validDiff,
      before: { ...validDiff.before, clauseText: '  20 calendar days.  ' },
      after: { ...validDiff.after, clauseText: '  15 calendar days.  ' },
    }
    const result = clauseDiffSchema.safeParse(padded)
    expect(result.success).toBe(true)
    // The schema strips the padding.
    expect(result.data?.after.clauseText).toBe('15 calendar days.')
  })
})

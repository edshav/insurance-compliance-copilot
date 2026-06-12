import { describe, expect, it } from 'vitest'
import { auditRecordSchema } from './audit'

// A well-formed audit record: an accepted conflict→conforms diff, grounded.
const validRecord = {
  id: '8f2b3c4d-0000-4000-8000-000000000001',
  decision: 'accept',
  applied: true,
  createdAt: '2026-06-12T14:03:00.000Z',
  diff: {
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
  },
}

describe('auditRecordSchema', () => {
  it('accepts a well-formed record', () => {
    expect(auditRecordSchema.safeParse(validRecord).success).toBe(true)
  })

  it('accepts a reject record (applied false)', () => {
    const rejected = { ...validRecord, decision: 'reject', applied: false }
    expect(auditRecordSchema.safeParse(rejected).success).toBe(true)
  })

  it('rejects an unknown decision', () => {
    const bad = { ...validRecord, decision: 'maybe' }
    expect(auditRecordSchema.safeParse(bad).success).toBe(false)
  })

  it('rejects an empty createdAt', () => {
    expect(
      auditRecordSchema.safeParse({ ...validRecord, createdAt: '' }).success,
    ).toBe(false)
  })

  it('re-validates the embedded diff (unchanged clauseText is rejected)', () => {
    const unchanged = {
      ...validRecord,
      diff: {
        ...validRecord.diff,
        after: {
          ...validRecord.diff.after,
          clauseText: validRecord.diff.before.clauseText,
        },
      },
    }
    expect(auditRecordSchema.safeParse(unchanged).success).toBe(false)
  })

  it('re-validates the embedded diff (assessed after-status needs a citation)', () => {
    const noCite = {
      ...validRecord,
      diff: { ...validRecord.diff, citations: [] },
    }
    expect(auditRecordSchema.safeParse(noCite).success).toBe(false)
  })

  it('rejects a malformed diff shape', () => {
    const bad = { ...validRecord, diff: { nope: true } }
    expect(auditRecordSchema.safeParse(bad).success).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import {
  complianceRegisterSchema,
  conformanceStatusSchema,
  registerRowSchema,
} from './register-schema'

// A minimal valid register: one assessed (cited) row + one unmapped not_assessed row.
const validRegister = {
  artifactId: 'test-sop',
  title: 'Test SOP',
  jurisdiction: 'CA',
  version: '1',
  synthetic: true,
  provenanceNote: 'Synthetic test fixture.',
  rows: [
    {
      id: 'r1',
      clauseRef: '§1 Acknowledgement',
      clauseText: 'We acknowledge a claim within 15 calendar days.',
      controllingCitations: [
        {
          jurisdiction: 'CA',
          instrument: '10 CCR',
          section: '2695.5',
          subsectionPath: ['e', '1'],
        },
      ],
      status: 'conforms',
    },
    {
      id: 'r2',
      clauseRef: '§2 Internal log',
      clauseText: 'We record suspected-fraud referrals internally.',
      controllingCitations: [],
      status: 'not_assessed',
    },
  ],
}

describe('conformanceStatusSchema', () => {
  it('accepts the three statuses', () => {
    for (const s of ['conforms', 'conflict', 'not_assessed']) {
      expect(conformanceStatusSchema.safeParse(s).success).toBe(true)
    }
  })

  it('rejects an unknown status', () => {
    expect(conformanceStatusSchema.safeParse('maybe').success).toBe(false)
  })
})

describe('complianceRegisterSchema', () => {
  it('accepts a well-formed register', () => {
    expect(complianceRegisterSchema.safeParse(validRegister).success).toBe(true)
  })

  it('accepts a not_assessed row with zero citations (unmapped clause)', () => {
    const unmappedOnly = { ...validRegister, rows: [validRegister.rows[1]] }
    expect(complianceRegisterSchema.safeParse(unmappedOnly).success).toBe(true)
  })

  it('rejects an assessed row (conforms/conflict) with zero citations', () => {
    const noCite = {
      ...validRegister,
      rows: [{ ...validRegister.rows[0], controllingCitations: [] }],
    }
    expect(complianceRegisterSchema.safeParse(noCite).success).toBe(false)
  })

  it('rejects duplicate row ids', () => {
    const dup = {
      ...validRegister,
      rows: [validRegister.rows[0], { ...validRegister.rows[0] }],
    }
    expect(complianceRegisterSchema.safeParse(dup).success).toBe(false)
  })

  it('rejects synthetic: false', () => {
    expect(
      complianceRegisterSchema.safeParse({ ...validRegister, synthetic: false })
        .success,
    ).toBe(false)
  })
})

describe('registerRowSchema', () => {
  it('rejects an unknown status on a row', () => {
    expect(
      registerRowSchema.safeParse({ ...validRegister.rows[0], status: 'maybe' })
        .success,
    ).toBe(false)
  })
})

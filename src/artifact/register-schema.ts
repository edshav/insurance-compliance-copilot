import { z } from 'zod'
import { citationPathSchema } from '#/shared'

export const conformanceStatusSchema = z.enum([
  'conforms',
  'conflict',
  'not_assessed',
])
export type ConformanceStatus = z.infer<typeof conformanceStatusSchema>

/** One register row: an insurer SOP/policy clause, the law it is controlled by, and
 *  the recorded conformance assessment. `clauseText` is what a slice-3 diff edits. */
export const registerRowSchema = z
  .object({
    id: z.string().min(1),
    clauseRef: z.string().min(1),
    clauseText: z.string().min(1),
    // Structured citations (reused from #/shared), not formatted strings — so they
    // are validatable against the corpus and filterable by section for the impact view.
    controllingCitations: z.array(citationPathSchema),
    status: conformanceStatusSchema,
    notes: z.string().min(1).optional(),
  })
  // Assessed ⇒ cited: you cannot judge conformance against nothing. A not_assessed
  // row may carry zero citations (unmapped) or some (mapped, awaiting judgment).
  .refine(
    (row) =>
      row.status === 'not_assessed' || row.controllingCitations.length >= 1,
    {
      message:
        'an assessed row (conforms/conflict) must carry at least one controlling citation',
      path: ['controllingCitations'],
    },
  )
export type RegisterRow = z.infer<typeof registerRowSchema>

export const complianceRegisterSchema = z
  .object({
    artifactId: z.string().min(1),
    title: z.string().min(1),
    jurisdiction: z.literal('CA'),
    version: z.string().min(1),
    // Honesty flag — this is never a real insurer filing.
    synthetic: z.literal(true),
    provenanceNote: z.string().min(1),
    rows: z.array(registerRowSchema).min(1),
  })
  // Row ids are unique so a row id is a stable diff/audit target in later slices.
  .refine(
    (reg) => new Set(reg.rows.map((r) => r.id)).size === reg.rows.length,
    {
      message: 'row ids must be unique within a register',
      path: ['rows'],
    },
  )
export type ComplianceRegister = z.infer<typeof complianceRegisterSchema>

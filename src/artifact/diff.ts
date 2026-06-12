// src/artifact/diff.ts
import { z } from 'zod'
import { citationPathSchema } from '#/shared'
import { conformanceStatusSchema } from './register-schema'

/** One side of the diff: the row fields a clause-level change touches. */
const rowStateSchema = z.object({
  clauseText: z.string().min(1),
  status: conformanceStatusSchema,
})

/** The agent-proposed, human-approved change to one register row (D6): the
 *  before-state the proposal was computed against (also the decide round's
 *  optimistic-concurrency token), the after-state applied atomically on accept,
 *  the law grounding the change, and the model's reviewable rationale. This is
 *  the pure artifact-level shape the slice-4 audit record stores. */
export const clauseDiffSchema = z
  .object({
    artifactId: z.string().min(1),
    rowId: z.string().min(1),
    before: rowStateSchema,
    after: rowStateSchema,
    citations: z.array(citationPathSchema),
    rationale: z.string().min(1),
  })
  // A diff must change the clause text — status-only changes are a later need.
  .refine((d) => d.after.clauseText !== d.before.clauseText, {
    message: 'after.clauseText must differ from before.clauseText',
    path: ['after', 'clauseText'],
  })
  // The register's assessed ⇒ cited invariant, applied to the proposed state:
  // a diff that lands on conforms/conflict must ground itself in ≥1 citation.
  .refine((d) => d.after.status === 'not_assessed' || d.citations.length >= 1, {
    message: 'an assessed after-status requires at least one citation',
    path: ['citations'],
  })
export type ClauseDiff = z.infer<typeof clauseDiffSchema>

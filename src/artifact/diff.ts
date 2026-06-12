// src/artifact/diff.ts
import { z } from 'zod'
import { citationPathSchema } from '#/shared'
import { conformanceStatusSchema } from './register-schema'

/** One side of the diff: the row fields a clause-level change touches. */
const rowStateSchema = z.object({
  // trim() strips accidental leading/trailing whitespace from client payloads;
  // max(800) matches assembleDiffPayload's MAX_CLAUSE_CHARS so /api/decide
  // rejects the same oversized revisions that the propose path would block.
  clauseText: z.string().trim().min(1).max(800),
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
  // A diff must change the clause text (status-only changes are a later need).
  // Normalise internal whitespace before comparing so a revision that only
  // collapses double-spaces is rejected here rather than silently accepted and
  // written with bytes the human never reviewed.
  .refine(
    (d) => {
      const norm = (s: string) => s.replace(/\s+/g, ' ')
      return norm(d.after.clauseText) !== norm(d.before.clauseText)
    },
    {
      message: 'after.clauseText must differ from before.clauseText',
      path: ['after', 'clauseText'],
    },
  )
  // The register's assessed ⇒ cited invariant, applied to the proposed state:
  // a diff that lands on conforms/conflict must ground itself in ≥1 citation.
  .refine((d) => d.after.status === 'not_assessed' || d.citations.length >= 1, {
    message: 'an assessed after-status requires at least one citation',
    path: ['citations'],
  })
export type ClauseDiff = z.infer<typeof clauseDiffSchema>

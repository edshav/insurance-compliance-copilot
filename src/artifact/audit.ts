// src/artifact/audit.ts
import { z } from 'zod'
import { clauseDiffSchema } from './diff'

/** One append-only audit-trail entry: a human accept/reject of a ClauseDiff
 *  (D6, killer-action step 6). Embeds the decided diff — DRY, and re-validated
 *  through clauseDiffSchema on read so a corrupt row fails loudly. No `actor`
 *  (a reserved DB-only column until M3 auth) and no `clauseRef` (immutable on
 *  the register row; identity is the diff's artifactId/rowId). */
export const auditRecordSchema = z.object({
  id: z.string().min(1),
  decision: z.enum(['accept', 'reject']),
  applied: z.boolean(), // true iff the register was mutated (an accept that landed)
  createdAt: z.string().min(1), // ISO timestamp (store maps pg timestamptz → ISO)
  diff: clauseDiffSchema,
})
export type AuditRecord = z.infer<typeof auditRecordSchema>

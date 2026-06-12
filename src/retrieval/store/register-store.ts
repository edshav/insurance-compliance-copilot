// src/retrieval/store/register-store.ts
// The register's pg persistence. It lives in the store layer beside
// chunk-store (the repo quarantines pg-backed runtime behind the #/retrieval
// barrel the routes dynamically import); the pure register/diff schemas stay
// in #/artifact.
import type { Pool } from 'pg'
import { complianceRegisterSchema, registerRowSchema } from '#/artifact'
import type { ClauseDiff, ComplianceRegister, RegisterRow } from '#/artifact'

type RegisterRowRow = {
  row_id: string
  clause_ref: string
  clause_text: string
  controlling_citations: RegisterRow['controllingCitations']
  status: string
  notes: string | null
}

/** Loads are parsed through the zod schemas — a corrupt row fails loudly,
 *  never a best-effort partial register (the slice-1 principle, on reads). */
function rowToRegisterRow(r: RegisterRowRow): RegisterRow {
  return registerRowSchema.parse({
    id: r.row_id,
    clauseRef: r.clause_ref,
    clauseText: r.clause_text,
    controllingCitations: r.controlling_citations,
    status: r.status,
    ...(r.notes === null ? {} : { notes: r.notes }),
  })
}

const ROW_COLS =
  'row_id, clause_ref, clause_text, controlling_citations, status, notes'

/** Insert the bundled register, idempotently. ON CONFLICT DO NOTHING on both
 *  tables: a re-seed neither duplicates nor clobbers — accepted edits win. */
export async function seedRegister(
  pool: Pool,
  register: ComplianceRegister,
): Promise<void> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query(
      `INSERT INTO register_artifacts
         (artifact_id, title, jurisdiction, version, synthetic, provenance_note)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (artifact_id) DO NOTHING`,
      [
        register.artifactId,
        register.title,
        register.jurisdiction,
        register.version,
        register.synthetic,
        register.provenanceNote,
      ],
    )
    for (let i = 0; i < register.rows.length; i++) {
      const r = register.rows[i]
      await client.query(
        `INSERT INTO register_rows
           (artifact_id, row_id, position, clause_ref, clause_text,
            controlling_citations, status, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (artifact_id, row_id) DO NOTHING`,
        [
          register.artifactId,
          r.id,
          i,
          r.clauseRef,
          r.clauseText,
          JSON.stringify(r.controllingCitations),
          r.status,
          r.notes ?? null,
        ],
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

export async function loadRegister(
  pool: Pool,
  artifactId: string,
): Promise<ComplianceRegister | null> {
  const art = await pool.query<{
    title: string
    jurisdiction: string
    version: string
    synthetic: boolean
    provenance_note: string
  }>(
    `SELECT title, jurisdiction, version, synthetic, provenance_note
       FROM register_artifacts WHERE artifact_id = $1`,
    [artifactId],
  )
  if (art.rows.length === 0) return null
  const a = art.rows[0]
  const rows = await pool.query<RegisterRowRow>(
    `SELECT ${ROW_COLS} FROM register_rows
      WHERE artifact_id = $1 ORDER BY position, row_id`,
    [artifactId],
  )
  return complianceRegisterSchema.parse({
    artifactId,
    title: a.title,
    jurisdiction: a.jurisdiction,
    version: a.version,
    synthetic: a.synthetic,
    provenanceNote: a.provenance_note,
    rows: rows.rows.map((r) => rowToRegisterRow(r)),
  })
}

export async function loadRow(
  pool: Pool,
  artifactId: string,
  rowId: string,
): Promise<RegisterRow | null> {
  const { rows } = await pool.query<RegisterRowRow>(
    `SELECT ${ROW_COLS} FROM register_rows
      WHERE artifact_id = $1 AND row_id = $2`,
    [artifactId, rowId],
  )
  return rows.length === 0 ? null : rowToRegisterRow(rows[0])
}

export type ApplyDiffResult =
  | { outcome: 'applied'; row: RegisterRow }
  | { outcome: 'stale' }
  | { outcome: 'missing' }

/**
 * Apply a human-ACCEPTED diff: one conditional UPDATE whose WHERE clause is
 * the diff's before-state — the optimistic-concurrency token the human
 * actually reviewed. Row changed since proposing (including a double-accept)
 * → 'stale', nothing written; row gone → 'missing'. Text and status land
 * atomically (the slice-1 invalidation rule's approved-together arm).
 */
export async function applyAcceptedDiff(
  pool: Pool,
  diff: ClauseDiff,
): Promise<ApplyDiffResult> {
  const { rows } = await pool.query<RegisterRowRow>(
    `UPDATE register_rows
        SET clause_text = $1, status = $2, notes = NULL, updated_at = now()
      WHERE artifact_id = $3 AND row_id = $4
        AND clause_text = $5 AND status = $6
      RETURNING ${ROW_COLS}`,
    [
      diff.after.clauseText,
      diff.after.status,
      diff.artifactId,
      diff.rowId,
      diff.before.clauseText,
      diff.before.status,
    ],
  )
  if (rows.length === 1) {
    return { outcome: 'applied', row: rowToRegisterRow(rows[0]) }
  }
  const exists = await pool.query(
    'SELECT 1 FROM register_rows WHERE artifact_id = $1 AND row_id = $2',
    [diff.artifactId, diff.rowId],
  )
  return exists.rows.length > 0 ? { outcome: 'stale' } : { outcome: 'missing' }
}

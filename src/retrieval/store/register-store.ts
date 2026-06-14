// src/retrieval/store/register-store.ts
// The register's pg persistence. It lives in the store layer beside
// chunk-store (the repo quarantines pg-backed runtime behind the #/retrieval
// barrel the routes dynamically import); the pure register/diff schemas stay
// in #/artifact.
import type { Pool, PoolClient } from 'pg'
import {
  auditRecordSchema,
  complianceRegisterSchema,
  registerRowSchema,
} from '#/artifact'
import { queryWithRetry } from './client'
import type {
  AuditRecord,
  ClauseDiff,
  ComplianceRegister,
  RegisterRow,
} from '#/artifact'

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
  const art = await queryWithRetry<{
    title: string
    jurisdiction: string
    version: string
    synthetic: boolean
    provenance_note: string
  }>(
    pool,
    `SELECT title, jurisdiction, version, synthetic, provenance_note
       FROM register_artifacts WHERE artifact_id = $1`,
    [artifactId],
  )
  if (art.rows.length === 0) return null
  const a = art.rows[0]
  const rows = await queryWithRetry<RegisterRowRow>(
    pool,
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
  const { rows } = await queryWithRetry<RegisterRowRow>(
    pool,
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
 * The before-state-conditioned UPDATE shared by applyAcceptedDiff and
 * recordDecision: one UPDATE whose WHERE clause is the diff's before-state (the
 * optimistic-concurrency token the human reviewed). 0 rows → classify stale
 * (row still there, changed — including a double-accept) vs missing (row gone).
 * Takes a client so the caller owns the transaction.
 */
async function conditionalUpdate(
  client: PoolClient,
  diff: ClauseDiff,
): Promise<ApplyDiffResult> {
  const { rows } = await client.query<RegisterRowRow>(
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
  const exists = await client.query(
    'SELECT 1 FROM register_rows WHERE artifact_id = $1 AND row_id = $2',
    [diff.artifactId, diff.rowId],
  )
  return exists.rows.length > 0 ? { outcome: 'stale' } : { outcome: 'missing' }
}

/**
 * Apply a human-ACCEPTED diff via the before-state-conditioned UPDATE. Retained
 * as the standalone write (no audit row); recordDecision is the audited entry
 * point the decide route uses.
 */
export async function applyAcceptedDiff(
  pool: Pool,
  diff: ClauseDiff,
): Promise<ApplyDiffResult> {
  const client = await pool.connect()
  try {
    return await conditionalUpdate(client, diff)
  } finally {
    client.release()
  }
}

// ── Audit trail (D6, killer-action step 6) ──────────────────────────────────

type AuditRecordRow = {
  id: string
  decision: string
  applied: boolean
  diff: unknown // jsonb — node-pg returns it already parsed
  created_at: Date
}

const AUDIT_COLS = 'id, decision, applied, diff, created_at'

/** Parsed through auditRecordSchema (the diff jsonb re-validated by
 *  clauseDiffSchema) — a corrupt audit row fails loudly, never a partial trail. */
function rowToAuditRecord(r: AuditRecordRow): AuditRecord {
  return auditRecordSchema.parse({
    id: r.id,
    decision: r.decision,
    applied: r.applied,
    createdAt: r.created_at.toISOString(),
    diff: r.diff,
  })
}

/** Append one audit row (append-only — never UPDATE/DELETE). The decided diff
 *  is stored whole as jsonb; actor is reserved (NULL) until M3 auth. */
async function insertAudit(
  client: PoolClient,
  decision: 'accept' | 'reject',
  applied: boolean,
  diff: ClauseDiff,
): Promise<AuditRecord> {
  const { rows } = await client.query<AuditRecordRow>(
    `INSERT INTO audit_records (artifact_id, row_id, decision, applied, diff)
       VALUES ($1, $2, $3, $4, $5)
     RETURNING ${AUDIT_COLS}`,
    [diff.artifactId, diff.rowId, decision, applied, JSON.stringify(diff)],
  )
  return rowToAuditRecord(rows[0])
}

export type RecordDecisionInput = {
  decision: 'accept' | 'reject'
  diff: ClauseDiff
}

export type RecordDecisionResult =
  | { outcome: 'applied'; row: RegisterRow; audit: AuditRecord }
  | { outcome: 'recorded'; audit: AuditRecord } // reject
  | { outcome: 'stale' }
  | { outcome: 'missing' }

/**
 * Record a HITL decision (D6, killer-action step 6). Reject: one append-only
 * INSERT, the register untouched. Accept: the conditional UPDATE and the audit
 * INSERT in ONE transaction — a mutated register always carries exactly one
 * audit row, or nothing is written (stale/missing roll back with no audit row).
 */
export async function recordDecision(
  pool: Pool,
  input: RecordDecisionInput,
): Promise<RecordDecisionResult> {
  const { decision, diff } = input
  const client = await pool.connect()
  try {
    if (decision === 'reject') {
      const audit = await insertAudit(client, 'reject', false, diff)
      return { outcome: 'recorded', audit }
    }
    await client.query('BEGIN')
    const update = await conditionalUpdate(client, diff)
    if (update.outcome !== 'applied') {
      await client.query('ROLLBACK')
      return update
    }
    const audit = await insertAudit(client, 'accept', true, diff)
    await client.query('COMMIT')
    return { outcome: 'applied', row: update.row, audit }
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** One register row's decision history, newest first (created_at DESC — the sole
 *  ordering contract). Empty array when the row has no decisions yet. */
export async function loadAuditTrail(
  pool: Pool,
  artifactId: string,
  rowId: string,
): Promise<AuditRecord[]> {
  const { rows } = await queryWithRetry<AuditRecordRow>(
    pool,
    `SELECT ${AUDIT_COLS} FROM audit_records
      WHERE artifact_id = $1 AND row_id = $2
      ORDER BY created_at DESC`,
    [artifactId, rowId],
  )
  return rows.map(rowToAuditRecord)
}

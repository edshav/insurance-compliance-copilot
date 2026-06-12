# M2 Audit Record Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Record every HITL accept/reject of a clause diff as an append-only audit trail (the change, its citations, the decision), surfaced as a per-row Decision history on the workbench.

**Architecture:** A new `audit_records` table (the decided `ClauseDiff` stored whole as `jsonb`, FK'd only to `register_artifacts`). A `recordDecision` store function writes the accept's register UPDATE and the audit INSERT in **one transaction**, and reject as one INSERT. `POST /api/decide` switches to `recordDecision` and returns the new entry; a new `GET /api/audit` serves the per-row trail; an `AuditTrail` component renders the history under each conflict row, prepended on decide.

**Tech stack:** TanStack Start (React 19) on Cloudflare Workers · Postgres + pgvector via `pg`/Hyperdrive · Zod v4 · TanStack Query v5 · Vitest (+ jsdom, Testcontainers) · oxlint/oxfmt. Spec: [2026-06-12-m2-audit-record-design.md](../specs/2026-06-12-m2-audit-record-design.md).

**Branch:** `m2/audit-record` (already checked out; the design doc is already committed there).

---

## Prerequisites & conventions

- **Validation gate:** `pnpm check` = `typecheck + lint + format:check + test`. Run it before declaring done. Run `pnpm run format` (oxlint --fix + oxfmt) before committing to keep the tree a fixed point.
- **Run a single test file:** `pnpm test <path>` (forwards to `vitest run <path>`). jsdom component files carry a `// @vitest-environment jsdom` pragma.
- **Integration tests need Docker** (Colima locally — already configured; Testcontainers spins a throwaway `pgvector/pg17`). The store test's `beforeAll` has a 120s timeout.
- **Import boundary (D8):** components import view types from `#/workbench`; pg-backed runtime stays behind the `#/retrieval` barrel that routes dynamically import. Pure schemas live in `#/artifact`.
- **Commit style:** `feat(m2): …` / `docs(m2): …`, ending with the `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>` trailer (the pre-commit hook runs oxlint+oxfmt on staged files).

---

## File structure

**Create:**

- `src/artifact/audit.ts` — `auditRecordSchema` (embeds `clauseDiffSchema`) + `AuditRecord` type.
- `src/artifact/audit.test.ts` — schema invariants (no DB).
- `src/retrieval/store/migrations/005_audit_records.sql` — the append-only table.
- `src/retrieval/store/audit-store.test.ts` — `recordDecision`/`loadAuditTrail` integration tests (Testcontainers).
- `src/routes/api/audit.ts` — `GET /api/audit?artifactId&rowId`.
- `src/components/workbench/text-diff-view.tsx` — shared `TextDiff` (extracted from `diff-card.tsx`).
- `src/components/workbench/audit-trail.tsx` — the per-row Decision history.
- `src/components/workbench/audit-trail.test.tsx` — jsdom component test.

**Modify:**

- `src/artifact/index.ts` — export the audit schema/type.
- `src/retrieval/store/register-store.ts` — `conditionalUpdate` helper + `recordDecision` + `loadAuditTrail`.
- `src/retrieval/index.ts` — export the new store fns/types.
- `src/workbench/types.ts` — `DecideResponse += audit`; add `AuditTrailResponse`.
- `src/workbench/index.ts` — re-export `AuditRecord` + `AuditTrailResponse`.
- `src/routes/api/decide.ts` — record via `recordDecision`, return `audit`.
- `src/components/workbench/diff-card.tsx` — use the shared `TextDiff`.
- `src/components/workbench/propose-fix.tsx` — prepend the returned audit into the trail cache.
- `src/components/workbench/impact-panel.tsx` — render `<AuditTrail/>` under conflict rows.
- `src/components/workbench/propose-fix.test.tsx` — add a prepend-on-accept test.
- `DECISIONS.md`, `README.md`, `CLAUDE.md` — D25 + status/roadmap.

---

## Task 1: Audit record schema (`#/artifact`)

**Files:**

- Create: `src/artifact/audit.ts`
- Create: `src/artifact/audit.test.ts`
- Modify: `src/artifact/index.ts`

- [ ] **Step 1: Write the failing test**

Create `src/artifact/audit.test.ts`:

```ts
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
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/artifact/audit.test.ts`
Expected: FAIL — `Cannot find module './audit'` (or `auditRecordSchema` undefined).

- [ ] **Step 3: Write the schema**

Create `src/artifact/audit.ts`:

```ts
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
```

- [ ] **Step 4: Export from the barrel**

In `src/artifact/index.ts`, append after the diff exports (after line 14):

```ts
export { auditRecordSchema } from './audit'
export type { AuditRecord } from './audit'
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm test src/artifact/audit.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 6: Commit**

```bash
pnpm run format
git add src/artifact/audit.ts src/artifact/audit.test.ts src/artifact/index.ts
git commit -m "feat(m2): auditRecordSchema — the pure audit-record shape

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 2: Migration — `005_audit_records.sql`

**Files:**

- Create: `src/retrieval/store/migrations/005_audit_records.sql`

- [ ] **Step 1: Write the migration**

Create `src/retrieval/store/migrations/005_audit_records.sql`:

```sql
-- Append-only audit trail of HITL diff decisions (D6, killer-action step 6).
-- The decided ClauseDiff is stored whole as jsonb (zod-validated on read).
-- FK'd only to register_artifacts: a row mutation/removal must never rewrite or
-- cascade away history (row_id is a plain column, no composite FK to
-- register_rows). App code never UPDATEs or DELETEs a row here.
CREATE TABLE IF NOT EXISTS audit_records (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id text NOT NULL REFERENCES register_artifacts(artifact_id) ON DELETE CASCADE,
  row_id      text NOT NULL,
  decision    text NOT NULL CHECK (decision IN ('accept', 'reject')),
  applied     boolean NOT NULL,            -- true iff the register was mutated
  actor       text,                        -- reserved auth hook (M3); inserted NULL, unprojected
  diff        jsonb NOT NULL,              -- the full ClauseDiff; zod-validated on read
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Covers the only read: one row's trail, newest first (created_at DESC is the
-- sole ordering contract).
CREATE INDEX IF NOT EXISTS audit_records_row_idx
  ON audit_records (artifact_id, row_id, created_at DESC);
```

- [ ] **Step 2: Verify the migration applies cleanly via the existing store test**

The existing `register-store.test.ts` calls `migrate()` in `beforeAll`, which now applies `005`. A green run proves the SQL is valid and non-breaking.

Run: `pnpm test src/retrieval/store/register-store.test.ts`
Expected: PASS (all existing register-store tests; the container runs migrations 001–005).

> If Docker isn't running: `colima start` first (see DECISIONS D22 / the Testcontainers-Colima memory).

- [ ] **Step 3: Commit**

```bash
git add src/retrieval/store/migrations/005_audit_records.sql
git commit -m "feat(m2): 005_audit_records migration (append-only, diff jsonb)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 3: Store — `recordDecision` + `loadAuditTrail`

**Files:**

- Modify: `src/retrieval/store/register-store.ts`
- Modify: `src/retrieval/index.ts`
- Create: `src/retrieval/store/audit-store.test.ts`

- [ ] **Step 1: Write the failing integration test**

Create `src/retrieval/store/audit-store.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { acmeRegister } from '#/artifact'
import type { ClauseDiff } from '#/artifact'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import {
  loadAuditTrail,
  loadRow,
  recordDecision,
  seedRegister,
} from './register-store'

const ACK = acmeRegister.rows.find((r) => r.id === 'ack-timeline')
if (!ACK) throw new Error('seed fixture lost its ack-timeline row')

// A conflict→conforms diff against the seeded ack-timeline row.
const diff: ClauseDiff = {
  artifactId: acmeRegister.artifactId,
  rowId: ACK.id,
  before: { clauseText: ACK.clauseText, status: ACK.status },
  after: {
    clauseText:
      'We acknowledge receipt of a claim within 15 calendar days of notice.',
    status: 'conforms',
  },
  citations: ACK.controllingCitations,
  rationale: '10 CCR § 2695.5(e)(1) allows at most 15 calendar days.',
}

describe('audit trail (integration)', () => {
  let db: TestDb

  beforeAll(async () => {
    db = await startTestDb()
    await seedRegister(db.pool, acmeRegister)
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('reject records an applied=false audit row and leaves the register untouched', async () => {
    const res = await recordDecision(db.pool, { decision: 'reject', diff })
    expect(res.outcome).toBe('recorded')
    if (res.outcome !== 'recorded') return
    expect(res.audit.decision).toBe('reject')
    expect(res.audit.applied).toBe(false)
    expect(res.audit.diff).toEqual(diff) // jsonb round-trips through clauseDiffSchema

    const row = await loadRow(db.pool, acmeRegister.artifactId, ACK.id)
    expect(row?.status).toBe('conflict') // unchanged
    expect(row?.clauseText).toBe(ACK.clauseText)

    const trail = await loadAuditTrail(db.pool, acmeRegister.artifactId, ACK.id)
    expect(trail).toHaveLength(1)
  })

  it('accept writes the register row AND an applied=true audit row atomically', async () => {
    const res = await recordDecision(db.pool, { decision: 'accept', diff })
    expect(res.outcome).toBe('applied')
    if (res.outcome !== 'applied') return
    expect(res.row.status).toBe('conforms')
    expect(res.row.clauseText).toBe(diff.after.clauseText)
    expect(res.audit.decision).toBe('accept')
    expect(res.audit.applied).toBe(true)

    const row = await loadRow(db.pool, acmeRegister.artifactId, ACK.id)
    expect(row?.status).toBe('conforms')
    expect(row?.clauseText).toBe(diff.after.clauseText)
  })

  it('loadAuditTrail returns the row history newest-first and accumulates', async () => {
    const trail = await loadAuditTrail(db.pool, acmeRegister.artifactId, ACK.id)
    expect(trail).toHaveLength(2) // reject, then accept
    expect(trail[0].decision).toBe('accept') // newest first (created_at DESC)
    expect(trail[1].decision).toBe('reject')
  })

  it('a stale accept (before-state no longer matches) writes no audit row', async () => {
    const before = await loadAuditTrail(
      db.pool,
      acmeRegister.artifactId,
      ACK.id,
    )
    const res = await recordDecision(db.pool, { decision: 'accept', diff })
    expect(res).toEqual({ outcome: 'stale' })
    const after = await loadAuditTrail(db.pool, acmeRegister.artifactId, ACK.id)
    expect(after).toHaveLength(before.length) // no new row
  })

  it('a missing-row accept writes no audit row', async () => {
    const res = await recordDecision(db.pool, {
      decision: 'accept',
      diff: { ...diff, rowId: 'nope' },
    })
    expect(res).toEqual({ outcome: 'missing' })
    expect(
      await loadAuditTrail(db.pool, acmeRegister.artifactId, 'nope'),
    ).toHaveLength(0)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/retrieval/store/audit-store.test.ts`
Expected: FAIL — `recordDecision`/`loadAuditTrail` are not exported.

- [ ] **Step 3: Refactor the conditional UPDATE + add the audit functions**

In `src/retrieval/store/register-store.ts`, update the imports at the top (replace lines 6–8):

```ts
import type { Pool, PoolClient } from 'pg'
import {
  auditRecordSchema,
  complianceRegisterSchema,
  registerRowSchema,
} from '#/artifact'
import type {
  AuditRecord,
  ClauseDiff,
  ComplianceRegister,
  RegisterRow,
} from '#/artifact'
```

Then replace the existing `applyAcceptedDiff` block (from `export type ApplyDiffResult =` through the end of the function — currently lines 133–172) with:

```ts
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
  const { rows } = await pool.query<AuditRecordRow>(
    `SELECT ${AUDIT_COLS} FROM audit_records
      WHERE artifact_id = $1 AND row_id = $2
      ORDER BY created_at DESC`,
    [artifactId, rowId],
  )
  return rows.map(rowToAuditRecord)
}
```

- [ ] **Step 4: Export from the retrieval barrel**

In `src/retrieval/index.ts`, replace the register-store export block (currently lines 17–23):

```ts
export type {
  ApplyDiffResult,
  RecordDecisionInput,
  RecordDecisionResult,
} from './store/register-store'
export {
  applyAcceptedDiff,
  loadAuditTrail,
  loadRegister,
  loadRow,
  recordDecision,
  seedRegister,
} from './store/register-store'
```

- [ ] **Step 5: Run the new test + the existing store test to verify both pass**

Run: `pnpm test src/retrieval/store/audit-store.test.ts`
Expected: PASS (5 tests).

Run: `pnpm test src/retrieval/store/register-store.test.ts`
Expected: PASS (the `applyAcceptedDiff` refactor is behavior-preserving).

- [ ] **Step 6: Commit**

```bash
pnpm run format
git add src/retrieval/store/register-store.ts src/retrieval/index.ts src/retrieval/store/audit-store.test.ts
git commit -m "feat(m2): recordDecision + loadAuditTrail (atomic accept, append-only)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 4: View types — `DecideResponse.audit` + `AuditTrailResponse`

**Files:**

- Modify: `src/workbench/types.ts`
- Modify: `src/workbench/index.ts`

- [ ] **Step 1: Update the type imports in `types.ts`**

In `src/workbench/types.ts`, replace line 5:

```ts
import type { AuditRecord, ClauseDiff, ConformanceStatus } from '#/artifact'
```

- [ ] **Step 2: Add `audit` to `DecideResponse` and add `AuditTrailResponse`**

In `src/workbench/types.ts`, replace the `DecideResponse` type (currently lines 97–106) with:

```ts
export type DecideResponse = {
  decision: 'accept' | 'reject'
  applied: boolean // true only for an accept that wrote the register
  row?: {
    rowId: string
    clauseRef: string
    clauseText: string
    status: ConformanceStatus
  }
  // Present on every 200 decide (accept-applied or reject) — the just-created
  // audit entry, prepended client-side into the row's Decision history.
  audit: AuditRecord
}

/** One register row's decision history, newest first (GET /api/audit). */
export type AuditTrailResponse = { records: AuditRecord[] }
```

- [ ] **Step 3: Re-export from the workbench barrel**

In `src/workbench/index.ts`, add `AuditTrailResponse` to the `./types` type export list (the block at lines 2–14) and `AuditRecord` to the `#/artifact` re-export (line 16):

```ts
export type {
  AnswerCardPayload,
  AuditTrailResponse,
  CardClaim,
  CardPassage,
  CardRoute,
  DecideRequest,
  DecideResponse,
  DiffCardPayload,
  ImpactMatch,
  ImpactRow,
  LawCitation,
  ProposeResponse,
} from './types'
// Re-exported so components import one domain for all card-rendering types.
export type { AuditRecord, ClauseDiff, ConformanceStatus } from '#/artifact'
```

- [ ] **Step 4: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS (no type errors; this only widens `DecideResponse` and adds a type).

- [ ] **Step 5: Commit**

```bash
pnpm run format
git add src/workbench/types.ts src/workbench/index.ts
git commit -m "feat(m2): DecideResponse.audit + AuditTrailResponse view types

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 5: `/api/decide` records via `recordDecision`

**Files:**

- Modify: `src/routes/api/decide.ts`

- [ ] **Step 1: Replace the handler body to record both decisions**

Replace the entire contents of `src/routes/api/decide.ts` with:

```ts
import { createFileRoute } from '@tanstack/react-router'

// The HITL decision (D6 — nothing is written without it), now recorded as an
// append-only audit entry (slice 6). The client round-trips the structured
// ClauseDiff; accept applies it AND writes its audit row in one transaction
// (the optimistic-concurrency token the human reviewed) — a stale proposal or
// double-accept is a 409, never a blind overwrite, and writes no audit row.
// Reject writes nothing to the register but records the decision. The diff is
// zod-validated inside the dynamic import (no schema dep in the route tree).

export const Route = createFileRoute('/api/decide')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return Response.json(
            {
              error:
                'Body must be JSON: { "decision": "accept"|"reject", "diff": {...} }',
            },
            { status: 400 },
          )
        }
        const decision = (raw as { decision?: unknown } | null)?.decision
        if (decision !== 'accept' && decision !== 'reject') {
          return Response.json(
            { error: 'decision must be "accept" or "reject".' },
            { status: 400 },
          )
        }

        try {
          const { clauseDiffSchema } = await import('#/artifact')
          const parsed = clauseDiffSchema.safeParse(
            (raw as { diff?: unknown }).diff,
          )
          if (!parsed.success) {
            return Response.json(
              { error: 'diff is not a valid clause diff.' },
              { status: 400 },
            )
          }
          const diff = parsed.data

          // Enforce the one sanctioned transition (conflict → conforms) for
          // both accept and reject: any other before/after pair is a
          // schema-valid diff the propose path can never produce.
          if (
            diff.before.status !== 'conflict' ||
            diff.after.status !== 'conforms'
          ) {
            return Response.json(
              {
                error:
                  'A proposed fix can only move a conflict row to conforms.',
              },
              { status: 422 },
            )
          }

          const { env } = await import('cloudflare:workers')
          const { createPool, recordDecision } = await import('#/retrieval')
          const pool = createPool(env.HYPERDRIVE.connectionString)
          try {
            const result = await recordDecision(pool, { decision, diff })
            if (result.outcome === 'missing') {
              return Response.json(
                { error: 'Unknown register row.' },
                { status: 404 },
              )
            }
            if (result.outcome === 'stale') {
              return Response.json(
                {
                  error:
                    'The clause changed since this proposal was drafted — nothing was written. Propose a fresh fix.',
                },
                { status: 409 },
              )
            }
            if (result.outcome === 'recorded') {
              return Response.json({
                decision: 'reject',
                applied: false,
                audit: result.audit,
              })
            }
            return Response.json({
              decision: 'accept',
              applied: true,
              row: {
                rowId: result.row.id,
                clauseRef: result.row.clauseRef,
                clauseText: result.row.clauseText,
                status: result.row.status,
              },
              audit: result.audit,
            })
          } finally {
            await pool.end()
          }
        } catch (err) {
          console.error('POST /api/decide failed:', err)
          return Response.json(
            { error: 'Recording the decision failed. Please try again.' },
            { status: 500 },
          )
        }
      },
    },
  },
})
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
pnpm run format
git add src/routes/api/decide.ts
git commit -m "feat(m2): /api/decide records each decision and returns the entry

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 6: `GET /api/audit` read route

**Files:**

- Create: `src/routes/api/audit.ts`
- Regenerate: `src/routeTree.gen.ts` (via the build, not `tsr generate`)

- [ ] **Step 1: Create the route**

Create `src/routes/api/audit.ts`:

```ts
import { createFileRoute } from '@tanstack/react-router'

// The per-row audit trail (D6, slice 6 read side): newest-first decision history
// for one register row. Worker-only deps are dynamically imported inside the
// handler (the /api/answer pattern). An unknown row is an empty trail, not a
// 404 — "no decisions yet" is a valid state.

/** Query must carry non-empty artifactId + rowId — manual check, no schema dep
 *  in the route tree (the /api/propose readTarget pattern). */
function readTarget(url: URL): { artifactId: string; rowId: string } | null {
  const artifactId = url.searchParams.get('artifactId')?.trim()
  const rowId = url.searchParams.get('rowId')?.trim()
  if (!artifactId || !rowId) return null
  return { artifactId, rowId }
}

export const Route = createFileRoute('/api/audit')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const target = readTarget(new URL(request.url))
        if (target === null) {
          return Response.json(
            { error: 'Pass non-empty artifactId and rowId query params.' },
            { status: 400 },
          )
        }
        try {
          const { env } = await import('cloudflare:workers')
          const { createPool, loadAuditTrail } = await import('#/retrieval')
          const pool = createPool(env.HYPERDRIVE.connectionString)
          try {
            const records = await loadAuditTrail(
              pool,
              target.artifactId,
              target.rowId,
            )
            return Response.json({ records })
          } finally {
            await pool.end()
          }
        } catch (err) {
          console.error('GET /api/audit failed:', err)
          return Response.json(
            { error: 'Loading the audit trail failed. Please try again.' },
            { status: 500 },
          )
        }
      },
    },
  },
})
```

- [ ] **Step 2: Regenerate the route tree**

The `tanstackStart()` vite plugin writes `src/routeTree.gen.ts` during the build (do **not** run `tsr generate` — it omits the `@tanstack/react-start` augmentation block and breaks `server`-handler typing).

Run: `pnpm run build`
Expected: build succeeds; `git status` shows `src/routeTree.gen.ts` modified to include `/api/audit`.

> If `pnpm run build` is unavailable offline, start the dev server until it logs ready, then stop it — the plugin regenerates the tree on startup too: `pnpm dev` (Ctrl-C once `src/routeTree.gen.ts` updates).

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS (the regenerated tree types the new route).

- [ ] **Step 4: Commit**

```bash
pnpm run format
git add src/routes/api/audit.ts src/routeTree.gen.ts
git commit -m "feat(m2): GET /api/audit — per-row decision history

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 7: Extract the shared `TextDiff` view

**Files:**

- Create: `src/components/workbench/text-diff-view.tsx`
- Modify: `src/components/workbench/diff-card.tsx`

- [ ] **Step 1: Create the shared component**

Create `src/components/workbench/text-diff-view.tsx`:

```tsx
import type { DiffSegment } from '#/workbench'

/** Word-level diff with semantic <del>/<ins> — shared by DiffCard and AuditTrail
 *  so the del/ins toning stays a single edit. The separator space stays OUTSIDE
 *  del/ins so each element holds exactly the changed words. */
export function TextDiff({ segments }: { segments: DiffSegment[] }) {
  return (
    <p className="text-sm leading-relaxed">
      {segments.map((s, i) => {
        const space = i > 0 ? ' ' : ''
        if (s.type === 'del') {
          return (
            <span key={i}>
              {space}
              <del className="rounded-sm bg-destructive/10 px-0.5 text-destructive">
                {s.text}
              </del>
            </span>
          )
        }
        if (s.type === 'ins') {
          return (
            <span key={i}>
              {space}
              <ins className="rounded-sm bg-emerald-600/15 px-0.5 no-underline text-emerald-700 dark:text-emerald-400">
                {s.text}
              </ins>
            </span>
          )
        }
        return (
          <span key={i}>
            {space}
            {s.text}
          </span>
        )
      })}
    </p>
  )
}
```

- [ ] **Step 2: Use it in `diff-card.tsx`**

In `src/components/workbench/diff-card.tsx`:

1. Delete the local `TextDiff` function (the block `/** The reviewable change… */ function TextDiff(...) { … }`, currently lines 12–49).
2. Add the import alongside the existing imports (after line 10, the `./status` import):

```tsx
import { TextDiff } from './text-diff-view'
```

The existing `<TextDiff segments={payload.textDiff} />` usage stays unchanged (`payload.textDiff` is `DiffSegment[]`).

- [ ] **Step 3: Run the diff-card test to verify no regression**

Run: `pnpm test src/components/workbench/diff-card.test.tsx`
Expected: PASS (rendering is identical).

- [ ] **Step 4: Commit**

```bash
pnpm run format
git add src/components/workbench/text-diff-view.tsx src/components/workbench/diff-card.tsx
git commit -m "refactor(m2): extract shared TextDiff view for reuse

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 8: `AuditTrail` component

**Files:**

- Create: `src/components/workbench/audit-trail.tsx`
- Create: `src/components/workbench/audit-trail.test.tsx`

- [ ] **Step 1: Write the failing component test**

Create `src/components/workbench/audit-trail.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { AuditTrail } from './audit-trail'
import type { AuditRecord } from '#/workbench'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const diff = {
  artifactId: 'acme-first-party-claims-sop',
  rowId: 'ack-timeline',
  before: {
    clauseText:
      'We acknowledge receipt of a claim within 20 calendar days of notice.',
    status: 'conflict' as const,
  },
  after: {
    clauseText:
      'We acknowledge receipt of a claim within 15 calendar days of notice.',
    status: 'conforms' as const,
  },
  citations: [
    {
      jurisdiction: 'CA' as const,
      instrument: '10 CCR' as const,
      section: '2695.5',
      subsectionPath: ['e', '1'],
    },
  ],
  rationale: '10 CCR § 2695.5(e)(1) allows at most 15 calendar days.',
}

const records: AuditRecord[] = [
  {
    id: 'aud-2',
    decision: 'accept',
    applied: true,
    createdAt: '2026-06-12T14:03:00.000Z',
    diff,
  },
  {
    id: 'aud-1',
    decision: 'reject',
    applied: false,
    createdAt: '2026-06-12T13:58:00.000Z',
    diff,
  },
]

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const renderTrail = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuditTrail
        artifactId="acme-first-party-claims-sop"
        rowId="ack-timeline"
      />
    </QueryClientProvider>,
  )

const expand = () =>
  fireEvent.click(screen.getByRole('button', { name: /decision history/i }))

describe('AuditTrail', () => {
  it('fetches on expand and renders accepted + rejected entries newest-first', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ records }))
    vi.stubGlobal('fetch', fetchMock)
    renderTrail()
    expand()
    expect(await screen.findByText('Accepted')).toBeDefined()
    expect(screen.getByText('Rejected')).toBeDefined()
    expect(screen.getByText(/Decision history \(2\)/)).toBeDefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/audit?artifactId=acme-first-party-claims-sop&rowId=ack-timeline',
    )
  })

  it('shows an explicit empty state when the row has no decisions', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(jsonResponse({ records: [] })),
    )
    renderTrail()
    expand()
    expect(await screen.findByText(/no decisions yet/i)).toBeDefined()
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/components/workbench/audit-trail.test.tsx`
Expected: FAIL — `Cannot find module './audit-trail'`.

- [ ] **Step 3: Write the component**

Create `src/components/workbench/audit-trail.tsx`:

```tsx
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, ChevronRight, XCircle } from 'lucide-react'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#/components/ui/collapsible'
import { wordDiff } from '#/workbench'
import type { AuditRecord, AuditTrailResponse } from '#/workbench'
import { TextDiff } from './text-diff-view'

async function fetchTrail(
  artifactId: string,
  rowId: string,
): Promise<AuditRecord[]> {
  const qs = new URLSearchParams({ artifactId, rowId }).toString()
  const res = await fetch(`/api/audit?${qs}`)
  if (!res.ok) throw new Error('Could not load the decision history.')
  return ((await res.json()) as AuditTrailResponse).records
}

/** Render the ISO timestamp in the viewer's locale; fall back to the raw value
 *  if it is unparseable rather than showing "Invalid Date". */
function formatStamp(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

function AuditEntry({ record }: { record: AuditRecord }) {
  const { diff, decision, createdAt } = record
  const accepted = decision === 'accept'
  return (
    <li className="space-y-1 rounded-md border bg-background p-2">
      <p className="flex flex-wrap items-center gap-2 text-xs font-medium">
        {accepted ? (
          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-3.5" aria-hidden />
            Accepted
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <XCircle className="size-3.5" aria-hidden />
            Rejected
          </span>
        )}
        <span className="text-muted-foreground">
          · {formatStamp(createdAt)}
        </span>
      </p>
      <TextDiff
        segments={wordDiff(diff.before.clauseText, diff.after.clauseText)}
      />
      <p className="text-xs text-muted-foreground">
        <span className="font-medium">Why:</span> {diff.rationale}
      </p>
    </li>
  )
}

/**
 * The append-only decision history for one register row (D6, killer-action
 * step 6): every human accept/reject of a proposed diff, newest first. Lazy —
 * fetches on first expand; a fresh decision is prepended into this query's cache
 * by ProposeFix, so it appears without a refetch.
 */
export function AuditTrail({
  artifactId,
  rowId,
}: {
  artifactId: string
  rowId: string
}) {
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: ['audit', artifactId, rowId],
    queryFn: () => fetchTrail(artifactId, rowId),
    enabled: open,
  })
  const records = query.data ?? []
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="rounded-md border"
    >
      <CollapsibleTrigger className="group flex w-full items-center gap-2 p-2 text-left text-xs font-medium">
        <ChevronRight
          className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden
        />
        Decision history{query.isSuccess ? ` (${records.length})` : ''}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 border-t p-2">
        {query.isPending ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : query.isError ? (
          <p className="text-xs text-destructive">
            Could not load the decision history.
          </p>
        ) : records.length === 0 ? (
          <p className="text-xs text-muted-foreground">No decisions yet.</p>
        ) : (
          <ul className="space-y-2">
            {records.map((r) => (
              <AuditEntry key={r.id} record={r} />
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/components/workbench/audit-trail.test.tsx`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
pnpm run format
git add src/components/workbench/audit-trail.tsx src/components/workbench/audit-trail.test.tsx
git commit -m "feat(m2): AuditTrail — per-row Decision history component

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 9: Wire the trail in — `ImpactPanel` + `ProposeFix` prepend

**Files:**

- Modify: `src/components/workbench/propose-fix.tsx`
- Modify: `src/components/workbench/impact-panel.tsx`
- Modify: `src/components/workbench/propose-fix.test.tsx`

- [ ] **Step 1: Write the failing prepend test**

In `src/components/workbench/propose-fix.test.tsx`, add this test inside the `describe('ProposeFix', …)` block (it asserts the decide `onSuccess` seeds the row's audit-trail cache):

```tsx
it('prepends the returned audit record into the row trail cache on accept', async () => {
  const audit = {
    id: 'aud-1',
    decision: 'accept' as const,
    applied: true,
    createdAt: '2026-06-12T14:03:00.000Z',
    diff: proposed.diff,
  }
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(jsonResponse(proposed))
    .mockResolvedValueOnce(
      jsonResponse({
        decision: 'accept',
        applied: true,
        row: {
          rowId: 'ack-timeline',
          clauseRef: '§1.2 Claim acknowledgement',
          clauseText: proposed.diff.after.clauseText,
          status: 'conforms',
        },
        audit,
      }),
    )
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <ProposeFix
        artifactId="acme-first-party-claims-sop"
        rowId="ack-timeline"
      />
    </QueryClientProvider>,
  )
  propose()
  fireEvent.click(await screen.findByRole('button', { name: /accept/i }))
  await screen.findByText(/written to the register/i)
  expect(
    client.getQueryData([
      'audit',
      'acme-first-party-claims-sop',
      'ack-timeline',
    ]),
  ).toEqual([audit])
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/components/workbench/propose-fix.test.tsx`
Expected: FAIL on the new test — `getQueryData(...)` is `undefined` (ProposeFix doesn't seed the cache yet).

- [ ] **Step 3: Prepend on decide success in `propose-fix.tsx`**

In `src/components/workbench/propose-fix.tsx`:

1. Replace the react-query import (line 2):

```tsx
import { useMutation, useQueryClient } from '@tanstack/react-query'
```

2. Add `AuditRecord` to the workbench type import (line 10):

```tsx
import type {
  AuditRecord,
  ClauseDiff,
  DecideResponse,
  ProposeResponse,
} from '#/workbench'
```

3. Inside the `ProposeFix` component, replace the two mutation declarations (currently lines 86–87):

```tsx
const queryClient = useQueryClient()
const propose = useMutation({ mutationFn: postPropose })
const decide = useMutation({
  mutationFn: postDecide,
  // The decide response carries the authoritative new entry; prepend it into
  // the row's Decision-history cache so it shows without a refetch (accept and
  // reject both record). Seeds [audit] if the trail wasn't loaded yet — the
  // panel refetches the full list from the DB when it is next opened.
  onSuccess: (data) => {
    queryClient.setQueryData<AuditRecord[]>(
      ['audit', artifactId, rowId],
      (old) => (old ? [data.audit, ...old] : [data.audit]),
    )
  },
})
```

- [ ] **Step 4: Render `AuditTrail` under conflict rows in `impact-panel.tsx`**

In `src/components/workbench/impact-panel.tsx`:

1. Add the import (after line 2, the `ProposeFix` import):

```tsx
import { AuditTrail } from './audit-trail'
```

2. Replace the conflict-row block (currently lines 54–58):

```tsx
{
  row.status === 'conflict' ? (
    <div className="mt-3 space-y-2">
      <ProposeFix artifactId={artifactId} rowId={row.rowId} />
      <AuditTrail artifactId={artifactId} rowId={row.rowId} />
    </div>
  ) : null
}
```

- [ ] **Step 5: Run the affected component tests**

Run: `pnpm test src/components/workbench/propose-fix.test.tsx src/components/workbench/impact-panel.test.tsx src/components/workbench/workbench-page.test.tsx`
Expected: PASS. (The collapsed `AuditTrail` has `enabled: false`, so it fires no fetch on render — `impact-panel`/`workbench-page` tests are unaffected; the new `propose-fix` prepend test passes.)

- [ ] **Step 6: Commit**

```bash
pnpm run format
git add src/components/workbench/propose-fix.tsx src/components/workbench/impact-panel.tsx src/components/workbench/propose-fix.test.tsx
git commit -m "feat(m2): surface the Decision history under conflict rows

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 10: Docs — DECISIONS D25, README, CLAUDE.md

**Files:**

- Modify: `DECISIONS.md`
- Modify: `README.md`
- Modify: `CLAUDE.md`

- [ ] **Step 1: Add D25 to `DECISIONS.md`**

In `DECISIONS.md`, insert this block immediately after the D24 section's `**Caveat …**` paragraph (it ends "…remains the hardening option if it is ever needed.") and before the `---` that precedes "## First-build-task resolutions":

```markdown
## D25 — M2 audit record: append-only trail, atomic with the write · DECIDED · 2026-06-12

**Decision.** Every HITL decision (D6, killer-action step 6) is recorded in an append-only `audit_records` table. Design doc: [2026-06-12-m2-audit-record-design.md](docs/superpowers/specs/2026-06-12-m2-audit-record-design.md).

- **Recorded atomically with the write.** `recordDecision` runs the accept's before-state-conditioned UPDATE and the audit INSERT in **one transaction** — a mutated register always carries exactly one audit row, or nothing is written (stale/missing roll back with no audit row). Reject is one append-only INSERT, the register untouched. Recorded outcomes are accept-that-applied + every reject; a stale (409) / missing (404) accept writes nothing.
- **The decided diff is stored whole as `jsonb`** and re-validated through `clauseDiffSchema` on read (the slice-1 "loud, never silent" rule on the trail). No flattened columns and no denormalized register fields: identity is `(artifact_id, row_id)`, the register is the source of truth, ordering is `created_at DESC`. FK'd only to `register_artifacts` — history outlives a mutated/removed row.
- **`POST /api/decide` returns the new entry** (the UI prepends it, no refetch); **`GET /api/audit?artifactId&rowId`** serves the per-row trail; a **Decision history** disclosure renders under each conflict row beside ProposeFix.
- **`actor` is a reserved bare nullable column**, inserted NULL and unprojected — irrecoverable later, so the column exists before the decisions it will describe; wired through schema/API/UI when M3 auth lands, no migration.

**Rejected.** A separate post-write audit INSERT from the route (a crash between the UPDATE and the INSERT would leave a mutated register with no audit row — the wrong failure mode for a compliance trail); flattened diff columns (a `ClauseDiff` field would force a table migration; the audit table is never queried by a diff's internals); a denormalized `clause_ref` (immutable here → recoverable by join; pure duplication + a source-of-truth trap); threading `actor` through the API while it is always null (premature — but the column is irrecoverable later, so it is reserved now).
```

- [ ] **Step 2: Tick the roadmap box + update status in `README.md`**

1. Line 106 — replace `  - [ ] Audit record (change + citations + decision)` with `  - [x] Audit record (change + citations + decision)`.

2. Line 5 — replace `the **HITL diff propose + accept/reject surface** have landed; the audit record is next.` with:

```
the **HITL diff propose + accept/reject surface**, and an **append-only audit trail of each decision** have landed; MCP tool exposure is next.
```

3. Line 123 — replace `the answer cards, and the HITL diff surface have landed; the audit record is next.` with:

```
the answer cards, the HITL diff surface, and the audit record have landed; MCP tool exposure is next.
```

4. Line 147 — replace the trailing sentence `The next question's impact view reflects the accepted change; the audit record of each decision is the next slice.` with:

```
The next question's impact view reflects the accepted change. Each decision (accept or reject) is appended to a per-row **Decision history**: `POST /api/decide` records it atomically with the write (reject records too, writing nothing) and returns the entry, and `GET /api/audit?artifactId&rowId` serves the trail, newest first.
```

- [ ] **Step 3: Update the status line in `CLAUDE.md`**

In `CLAUDE.md`, replace the sentence `**M2's next slice is the audit record.**` with:

```
**M2's audit-record slice has landed:** an append-only `audit_records` table (`005_audit_records.sql`; the decided `ClauseDiff` stored whole as `jsonb`, FK'd only to `register_artifacts`), `recordDecision`/`loadAuditTrail` in `register-store.ts` (accept's register UPDATE + the audit INSERT in one transaction; reject records too, writing nothing), `POST /api/decide` recording each decision and returning it, `GET /api/audit` serving the per-row trail, and an `AuditTrail` **Decision history** panel under conflict rows. **M2's next slice is MCP tool exposure.**
```

- [ ] **Step 4: Verify the docs render (no broken relative links / format)**

Run: `pnpm run format:check`
Expected: PASS (oxfmt formats Markdown; if it reports changes, run `pnpm run format` and re-stage).

- [ ] **Step 5: Commit**

```bash
pnpm run format
git add DECISIONS.md README.md CLAUDE.md
git commit -m "docs(m2): D25 audit record; README roadmap + CLAUDE status

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 11: Full validation gate

**Files:** none (verification only)

- [ ] **Step 1: Run the full gate**

Run: `pnpm check`
Expected: PASS — `typecheck` (incl. `cf-types`), `lint` (oxlint), `format:check` (oxfmt), and `test` (all suites: artifact unit, store + audit integration via Testcontainers, jsdom components).

> Requires Docker (Colima) running for the Testcontainers suites. If a formatting diff appears, run `pnpm run format`, re-stage, and amend the relevant commit.

- [ ] **Step 2: Manual smoke (optional, offline)**

With a local pgvector store seeded (`FAKE_AI=1` in `.dev.vars`, `EMBEDDER=fake` index, `pnpm run seed:register`), run `pnpm dev` and exercise the loop: ask a question whose impact view has a conflict row → **Propose fix** → **Accept** → expand **Decision history** (1 entry); ask again → **Reject** → the history shows both, newest first.

- [ ] **Step 3: Confirm the branch is clean and ready**

Run: `git status` (clean) and `git log --oneline main..HEAD` (the slice's commits in order).

---

## Self-review checklist (completed during planning)

- **Spec coverage:** auditRecordSchema (T1), migration (T2), recordDecision+loadAuditTrail with atomic accept / reject-only-audit / stale-no-audit / newest-first / jsonb round-trip (T3), DecideResponse.audit + AuditTrailResponse (T4), decide route records + returns (T5), GET /api/audit (T6), per-row Decision-history UI with prepend-on-decide (T7–T9), DECISIONS/README/CLAUDE (T10), full gate (T11). Out-of-scope items (actor population, global view, MCP, stale-attempt logging) are not tasked, by design.
- **Type consistency:** `recordDecision` returns `RecordDecisionResult` (`applied`/`recorded`/`stale`/`missing`), consumed verbatim in `decide.ts`; `AuditRecord` (id, decision, applied, createdAt, diff) is identical in schema (T1), store (T3), types (T4), component (T8), and the prepend cache (T9); `['audit', artifactId, rowId]` is the one query key in both `AuditTrail` and `ProposeFix`; `TextDiff` takes `DiffSegment[]` in both call sites.
- **No placeholders:** every code step carries the full content; commands have expected output.

```

```

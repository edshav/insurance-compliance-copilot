# Audit record (change + citations + decision) — design

**Status:** design recorded, pre-implementation (decisions surfaced for review;
the scoping choices below were approved, then the data model was revised against a
spec review — see "Review revisions" at the end)
**Date:** 2026-06-12
**Roadmap slice:** M2 → "Audit record (change + citations + decision)"
([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D6 (HITL is the default — record the change, its citations,
and the accept/reject as an audit trail), D8 (domain folders + import boundary),
D10 (Workers; stateless isolates), D23 (thick server view-model; binding adapters;
"the diff/audit slices own the write schema"),
D24 ([HITL diff surface](2026-06-11-m2-hitl-diff-design.md) — the decide handler was
built so it "computes everything it will need" for this slice), the slice-1
status-invalidation rule
([2026-06-10 artifact-schema design](2026-06-10-m2-compliance-artifact-schema-design.md)),
[docs/spec.md](../../spec.md) (killer action step 6 — the audit trail).

## Context & scope

The HITL diff surface (D24) landed the centerpiece loop's steps 3–5: flagged clause
→ minimal diff → human accept/reject → write. Two seams were left explicitly for this
slice. [`decide.ts`](../../../src/routes/api/decide.ts) returns `{ applied: false }`
on reject with the comment _"Recorded as an audit event in the next slice; nothing
written."_, and the D24 spec scoped the audit record as "the decide handler computes
everything it will need." This slice closes the loop's **step 6**: every accept/reject
is recorded as an **append-only audit trail** carrying the change, its citations, and
the decision.

The `ClauseDiff` the client round-trips already carries everything an audit record
needs — `artifactId`, `rowId`, `before`/`after` (clause text + status), `citations`
(`CitationPath[]`), and `rationale` — so the record is written from the diff + the
decision, with no extra model call and no client-supplied substance.

In scope: the `auditRecordSchema` (pure, in `#/artifact`), the `audit_records`
migration + store functions (record + read) in the existing pg store layer, the
decide route recording each decision **atomically** with the register write, a new
`GET /api/audit` read route, and a per-row **Decision history** panel under the
conflict/diff surface.

Out of scope (deferred, not omitted): **actor population** (no auth anywhere yet —
M3 hardening; a bare nullable column is reserved now, see locked decision 6); a
global/cross-row audit view; **MCP tool exposure** (the next roadmap slice);
logging of stale/missing accept _attempts_ (only accept-that-applied and every
reject are recorded); CSV/export; editing or redacting history.

## Approved scope choices (this session)

1. **Slice goes the full distance** — record + read API + UI panel — matching every
   prior M2 slice (backend + a visible surface) and making the loop's final step,
   the audit trail, visible in the demo.
2. **Actor: a bare nullable DB column, reserved but unwired.** The column lands now
   so auth (M3) needs no migration, but `actor` is **not** carried through the
   schema, route, response, or UI while it would only ever be `null` — see locked
   decision 6 for the irrecoverable-vs-recoverable rationale.
3. **Record on accept-that-applied + every reject only.** The trail =
   {every register mutation} ∪ {every explicit reject}. A stale (409) or missing
   (404) accept is a failed action, not a recorded decision — no row. Rejected:
   logging every decide attempt (noise; nothing was decided when nothing was
   actionable). `applied` is retained as the explicit "did this change state" flag
   even though it is currently derivable from `decision`, so the policy can later
   widen without a migration.
4. **UI surfaces per-row, under the conflict/diff surface.** Each conflict row
   expands to its own decision history, consistent with how `DiffCard`/`ProposeFix`
   already attach under conflict rows. Rejected: a global always-visible audit-log
   section (the page is question-driven, not a dashboard).

## Locked decisions (this session)

1. **Atomic accept: the register UPDATE and the audit INSERT share one
   transaction.** This is the reason for a new `recordDecision` entry point over a
   second post-write INSERT from the route. The D24 accept is already one
   conditional `UPDATE … WHERE clause_text = before AND status = before`; folding the
   audit INSERT into the **same** transaction makes "every register mutation has
   exactly one audit row" an enforced invariant. A separate post-write step would
   admit a mutated register with no audit row (or vice versa) on a crash between the
   two writes — the wrong failure mode for a compliance trail. Rejected: that
   separate step (B), and an event-sourced register where the log is the source of
   truth (C — a full rewrite of the register persistence + optimistic-concurrency
   design for zero MVP benefit).
2. **Append-only, FK'd at the artifact level only — history outlives the row.**
   `audit_records` references `register_artifacts(artifact_id)` but `row_id` is a
   plain indexed column with **no composite FK** to `register_rows`. A row mutation
   must never rewrite history, and the log must outlive the mutable row it audits.
   A consequence, stated explicitly as an intended property: **an audit row may
   reference an `(artifact_id, row_id)` that no longer exists in `register_rows`.**
   (This app never deletes rows, so it does not arise today, but the model permits
   it by design — the audit trail is independent of the register's current rows.)
   App code never `UPDATE`s or `DELETE`s an audit row.
3. **Identity is `(artifact_id, row_id)`; the register is the source of truth.** The
   audit table stores **no denormalized register fields** (no `clause_ref`). In this
   register `clause_ref` is immutable — the accept UPDATE only touches `clause_text`
   and `status` — so a stored copy would always equal a join to `register_rows`:
   pure duplication with no point-in-time value, and a future "which is
   authoritative?" trap. The per-row UI already has `clauseRef` from its row context;
   a future global view can join (lossless, since `clause_ref` is immutable). If
   `clause_ref` ever becomes mutable, a decide-time snapshot becomes meaningful —
   revisit then.
4. **The diff is stored as one `jsonb` value, zod-validated on read.** The whole
   `ClauseDiff` lands in a single `diff jsonb` column, not flattened across
   `before_*`/`after_*`/`citations`/`rationale` columns. We never query the audit
   table by a diff's internals (the only read is by `(artifact_id, row_id)` ordered
   by time), `citations` was already `jsonb` (so a "flattened" row was half-jsonb
   anyway), and a single column matches `AuditRecord.diff` exactly and lets
   `ClauseDiff` gain a field without a table migration. `auditRecordSchema` **reuses
   `clauseDiffSchema`** for that `diff`, so a corrupt/hand-edited value fails loudly
   on read (the slice-1 "loud, never silent" principle extended to the audit trail).
5. **Reject is always recorded; accept is recorded only when it applied.** Reject
   touches no register state, so staleness is irrelevant to it — a reject of a valid
   `conflict → conforms` proposal is recorded unconditionally (`applied = false`),
   as one INSERT. Accept records inside the transaction only when the conditional
   UPDATE returned a row (`applied = true`); stale/missing roll back with no audit
   row. The route already zod-validates the `ClauseDiff` and enforces the one
   sanctioned transition (`before.status === 'conflict' && after.status ===
'conforms'`) for **both** decisions before recording — so only valid proposals are
   ever audited, and `recordDecision` stores the already-validated diff verbatim.
6. **`actor` is a reserved bare column, not yet wired — because it is irrecoverable
   later.** Unlike `clause_ref` (always recoverable by join), you can never
   retroactively learn _who_ made a past decision, so the column must exist before
   the first decision it would describe. It lands now as nullable, documented as the
   auth hook, and is **inserted as `NULL` and not projected on read** — kept out of
   `auditRecordSchema`, `recordDecision`'s input, the decide response, and the UI
   while it would only ever be null. M3 auth adds it to the read path + schema + UI
   with no migration.
7. **Ordering is defined solely by `created_at DESC`.** That is the audit history's
   one ordering contract — never by `id` (a random uuid carries no order). Decisions
   are human-paced, so they do not collide at pg's microsecond `timestamptz`
   resolution; the covering index `(artifact_id, row_id, created_at DESC)` serves the
   read directly.
8. **The decide response carries the new entry; the read route serves history.**
   `POST /api/decide` returns the freshly-created `AuditRecord` so the UI prepends it
   with no refetch (the loop feels immediate). `GET /api/audit` loads a row's
   existing trail on mount (history from earlier questions/sessions). Both are used.
9. **Persistence stays in the existing pg store layer** (`src/retrieval/store/`),
   beside `register-store.ts`: `005_audit_records.sql` joins the single ordered
   migrations ledger; the record/read functions live in `register-store.ts` (they
   are the register's write/read counterparts). The **pure** `auditRecordSchema`
   lives in `#/artifact` (the artifact domain "grows diff + audit logic beside it",
   per slice-1). This mirrors D24's split exactly.

## Module layout

```
src/artifact/
  audit.ts                          # auditRecordSchema (zod, embeds clauseDiffSchema) + AuditRecord
  audit.test.ts                     # schema invariants
  index.ts                          # += auditRecordSchema, AuditRecord

src/retrieval/store/
  migrations/005_audit_records.sql  # audit_records (append-only; diff jsonb)
  register-store.ts                 # += recordDecision, loadAuditTrail; conditionalUpdate helper
  register-store.test.ts            # += atomic accept, reject-only-audit, stale-no-audit, trail order
src/retrieval/index.ts              # += recordDecision, loadAuditTrail, RecordDecisionResult

src/workbench/
  types.ts                          # DecideResponse += audit; AuditTrailResponse
  index.ts                          # re-exports as needed

src/components/workbench/
  audit-trail.tsx                   # presentational: per-row decision history list
  audit-trail.test.tsx              # jsdom: accepted/rejected entries, empty, prepend-on-decide
  propose-fix.tsx                   # on decide success, surface the returned audit entry
  impact-panel.tsx                  # conflict rows render <AuditTrail/> beside <ProposeFix/>

src/routes/api/
  decide.ts                         # calls recordDecision; response += audit
  audit.ts                          # GET /api/audit?artifactId&rowId
```

`#/workbench` stays client-bundle-safe — the audit view types reuse `#/artifact`
types (`AuditRecord`) and the component imports only types, no pg/node runtime.

## Data contracts

```ts
// #/artifact — the pure, auditable record (zod; the store re-validates on read).
// Embeds the decided ClauseDiff (DRY) plus the decision envelope. No actor and no
// clause_ref here: actor is a reserved DB-only column; clause_ref lives on the row.
type AuditRecord = {
  id: string // uuid
  decision: 'accept' | 'reject'
  applied: boolean // true iff the register was mutated
  createdAt: string // ISO timestamp (JSON/jsdom-friendly)
  diff: ClauseDiff // before/after/citations/rationale — the change + its grounding
}

// #/workbench — view-model deltas. One unified shape for every 200 decide.
type DecideResponse = {
  decision: 'accept' | 'reject'
  applied: boolean
  row?: {
    rowId: string
    clauseRef: string
    clauseText: string
    status: ConformanceStatus
  }
  audit: AuditRecord // ALWAYS present on a 200 decide (accept-applied or reject)
}
type AuditTrailResponse = { records: AuditRecord[] } // newest-first (created_at DESC)
```

`row?` is the only conditional field: an accept that applied returns the updated row,
a reject returns none. `audit` is required — every successful decide produces exactly
one record. (Stale 409 / missing 404 are error responses, not `DecideResponse`.)

## Persistence (`005_audit_records.sql`)

```sql
CREATE TABLE IF NOT EXISTS audit_records (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  artifact_id text NOT NULL REFERENCES register_artifacts(artifact_id) ON DELETE CASCADE,
  row_id      text NOT NULL,                 -- plain column, NOT FK'd to register_rows
  decision    text NOT NULL CHECK (decision IN ('accept','reject')),
  applied     boolean NOT NULL,              -- true iff the register was mutated
  actor       text,                          -- reserved auth hook (M3); inserted NULL, unprojected
  diff        jsonb NOT NULL,                -- the full ClauseDiff; zod-validated on read
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_records_row_idx
  ON audit_records (artifact_id, row_id, created_at DESC);
```

`gen_random_uuid()` is built into pg17 (the testcontainers image + Supabase). The
index covers the per-row, newest-first read.

## Store layer (`register-store.ts`)

- Extract the D24 conditional UPDATE + stale/missing classification into a private
  `conditionalUpdate(client, diff): ApplyDiffResult` taking a transaction client (so
  both the existing `applyAcceptedDiff` and the new `recordDecision` share one copy of
  the before-state SQL — no drift).
- `recordDecision(pool, { decision, diff }): Promise<RecordDecisionResult>` — inserts
  `(artifact_id = diff.artifactId, row_id = diff.rowId, decision, applied, actor =
NULL, diff = JSON.stringify(diff))` (the `controlling_citations` JSON pattern from
  `seedRegister`):
  - **accept:** `BEGIN` → `conditionalUpdate` → if `applied`, `INSERT … RETURNING`
    the audit row (`applied = true`) → `COMMIT`; if `stale`/`missing`, `ROLLBACK`,
    return that outcome with **no** audit row. Returns `{ outcome: 'applied', row,
audit }` / `{ outcome: 'stale' }` / `{ outcome: 'missing' }`.
  - **reject:** one `INSERT … RETURNING` the audit row (`applied = false`); no row
    lookup (nothing denormalized). Returns `{ outcome: 'recorded', audit }`.
- `loadAuditTrail(pool, artifactId, rowId): Promise<AuditRecord[]>` — `SELECT id,
decision, applied, diff, created_at … ORDER BY created_at DESC`, each row parsed
  through `auditRecordSchema` (the `diff` jsonb re-validated by `clauseDiffSchema`;
  `created_at` → ISO string; `actor` not selected).
- A small `rowToAuditRecord` mirrors `rowToRegisterRow`: maps the columns → the
  `AuditRecord` shape and `.parse`s.

```ts
type RecordDecisionResult =
  | { outcome: 'applied'; row: RegisterRow; audit: AuditRecord }
  | { outcome: 'recorded'; audit: AuditRecord } // reject
  | { outcome: 'stale' }
  | { outcome: 'missing' }
```

## Routes

Both follow the established `/api/answer` + D24 pattern: worker-only deps
dynamically imported inside the handler; generic 500s with the real error
`console.error`-logged; specific actionable 4xx for request-state errors; no schema
dependency in the route tree (validation inside the dynamic import).

- **`POST /api/decide`** — unchanged front half (JSON parse, `decision` check, `diff`
  zod-validation, the `conflict → conforms` 422 guard). Then calls
  `recordDecision(pool, { decision, diff })` and maps the result: `applied` → 200
  `{ decision, applied: true, row, audit }`; `recorded` → 200 `{ decision: 'reject',
applied: false, audit }`; `stale` → 409; `missing` → 404 (both unchanged messages,
  no audit). The reject path now does a DB write (the audit INSERT), so it acquires a
  pool like the accept path.
- **`GET /api/audit?artifactId=…&rowId=…`** — new read route. Manual query-param
  validation (the `propose.ts` `readTarget` pattern, reading
  `new URL(request.url).searchParams`); 400 on missing/empty params; 200
  `{ records }` newest-first via `loadAuditTrail`. An unknown row is simply an empty
  trail (200 `{ records: [] }`), not a 404 — "no decisions yet" is a valid state.

## UI

`ImpactPanel` renders `<AuditTrail artifactId rowId/>` under each `conflict` row,
beside the existing `<ProposeFix/>`. A **Decision history** disclosure:

```
Decision history (2)                                    (collapsed by default)
  ✓ Accepted · 2026-06-12 14:03
      conflict → conforms
      …within ~~20~~ ++15++ calendar days of notice.    (wordDiff over diff.before/after)
      Grounded in: 10 CCR § 2695.5(e)(1)
      Why: §2695.5(e)(1) requires acknowledgment within 15 calendar days…
  ✗ Rejected · 2026-06-12 13:58
      (same diff, struck/inserted runs; "nothing was written")
```

- `AuditTrail` is presentational over `AuditRecord[]` + a loading/empty state, taking
  only `artifactId`/`rowId` (the conflict row above already shows `clauseRef`; each
  entry is self-describing via its embedded `diff`). Accepted entries take an
  emerald-toned badge, rejected a muted/destructive one — consistent with the impact
  panel's status colors and the diff card's del/ins toning. The `before → after` word
  diff reuses `wordDiff(diff.before.clauseText, diff.after.clauseText)`.
- **Data flow:** the trail is a TanStack Query (`['audit', artifactId, rowId]`,
  already-wired `QueryClient`) fetching `GET /api/audit`, lazy on first expand. On a
  successful decide in `ProposeFix`, the returned `audit` is **prepended into that
  query's cache** via `setQueryData(['audit', artifactId, rowId], …)` — a fresh
  decision appears immediately, no refetch (the decide response already carries the
  authoritative new entry, so an invalidate would only add a redundant round-trip).
- The impact rows above keep their as-answered snapshot (honest: that's what the
  answer was computed against); the history panel is the durable, cross-question
  record of what was decided on that clause.

## Testing (TDD; `pnpm test` / `pnpm check`)

- `audit.test.ts` — schema invariants: a valid record round-trips; the embedded
  `diff` is re-validated (unchanged-text / assessed-without-citations rejected via
  `clauseDiffSchema`); a bad `decision`/`createdAt` is rejected; a malformed `diff`
  jsonb shape is rejected.
- `register-store.test.ts` (testcontainers, the existing pattern) — accept writes the
  register row **and** an `applied = true` audit row in one transaction; reject writes
  an `applied = false` audit row and leaves the register untouched; a **stale** accept
  writes **no** audit row (and no register change); `loadAuditTrail` is newest-first
  (`created_at DESC`) and **accumulates** across multiple decisions (append-only); the
  stored `diff` jsonb round-trips through `clauseDiffSchema`.
- Component (jsdom) — `AuditTrail` renders accepted/rejected entries, the empty/"no
  decisions yet" state, and prepends a new entry after a mocked decide; `ProposeFix`
  surfaces the returned `audit` into the trail on accept and on reject.
- Routes stay thin; no workerd tests (consistent with `/api/answer` + D24) — manual
  verification via `pnpm dev` with `FAKE_AI=1` against the local pgvector store:
  propose → accept → see the entry; ask again → reject → see both in history.

## DECISIONS.md / README / CLAUDE.md

- **D25** — Audit record: append-only `audit_records` FK'd at the artifact level
  only (history outlives the row), the decided `ClauseDiff` stored as one `jsonb`
  value and re-validated on read; written **atomically** with the register UPDATE on
  accept (one transaction) and unconditionally on reject; records accept-that-applied
  - every reject (stale/missing accepts write nothing); identity is
    `(artifact_id, row_id)` with no denormalized register fields; ordering is
    `created_at DESC`; the decide response carries the new entry and `GET /api/audit`
    serves the per-row trail; `actor` is a reserved bare nullable column (irrecoverable
    later), unwired until M3 auth.
- README: tick the "Audit record (change + citations + decision)" roadmap box;
  the local-dev HITL walkthrough gains the "see the decision in history" step; the
  HITL paragraph's closing "the audit record … is the next slice" updates to landed.
- CLAUDE.md: status line (M2 audit slice landed; next is MCP tool exposure) +
  `GET /api/audit` and the `audit_records` table noted in the layout/commands.

## Review revisions (2026-06-12, post-spec-review)

The data model was tightened after a spec review; the loop/transaction/UI design is
unchanged. What moved, and why:

1. **Dropped `clause_ref` from the audit table entirely** (was a denormalized label).
   It is immutable in this register, so a stored copy is pure duplication and a
   source-of-truth trap; identity is `(artifact_id, row_id)`, the register is
   authoritative (locked decision 3). Side benefit: the reject path needs no lookup.
2. **Stored the diff as one `diff jsonb` column** instead of flattening
   `before_*`/`after_*`/`citations`/`rationale`. We never query by diff internals, it
   matches `AuditRecord.diff`, and `ClauseDiff` can evolve without a migration (locked
   decision 4).
3. **`actor` reduced to a bare, unwired DB column** — kept (it is irrecoverable
   later) but removed from the schema/route/response/UI while it would only be null
   (locked decision 6).
4. **Made the artifact-level-only FK's dangling-reference property explicit** (locked
   decision 2) and **the `created_at DESC` ordering contract explicit** (locked
   decision 7).
5. **Unified the decide response** to `{ decision, applied, row?, audit }` with
   `audit` **required** (every 200 decide yields exactly one record) and only `row?`
   conditional.

```

```

# HITL diff propose + accept/reject surface — design

**Status:** design recorded, pre-implementation (autonomous session — decisions
surfaced in the PR for review rather than pre-approved)
**Date:** 2026-06-11
**Roadmap slice:** M2 → "HITL diff propose + accept/reject surface"
([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D6 (HITL diff to a structured artifact), D8 (domain folders +
import boundary), D10 (Workers; stateless isolates), D11 (co-located Workers AI),
D23 (thick server view-model; binding adapters; "the diff/audit slices own the write
schema"), the slice-1 design's **status-invalidation rule**
([2026-06-10 artifact-schema design](2026-06-10-m2-compliance-artifact-schema-design.md)),
[docs/spec.md](../../spec.md) (killer action steps 3–4)

## Context & scope

The answer-card slice landed: the workbench page renders `AnswerCardPayload`, whose
impact view lists register rows the cited law touches — `rowId` was designed as "the
future HITL-diff target". This slice builds the centerpiece's steps 3–5: **flagged
clause → minimal diff → human accept/reject → write**. It is also, per the slice-1
design and D23, **the first write** — register persistence lands here.

In scope: the `ClauseDiff` schema, register persistence (migration + store + seed
CLI), the propose LLM step (binding + fake adapters), `POST /api/propose` +
`POST /api/decide`, the diff card UI with accept/reject, and `/api/answer` switching
its register read to the DB so accepted diffs are visible on the next question.

Out of scope (later slices): the audit record (slice 4 — change + citations +
decision; the decide handler computes everything it will need), MCP exposure
(slice 5), auth/rate limiting (M3 hardening), proposal editing by the human,
register browsing UI.

## Locked decisions (this session)

1. **Server-grounded proposal evidence.** `/api/propose` takes only
   `{ artifactId, rowId }`. The server loads the row from Postgres and fetches the
   controlling-law text **by structured citation** from the indexed chunks table
   (new `chunksByCitation` store fn; same bidirectional prefix semantics as
   `matchImpact`). No client-supplied evidence (the client cannot feed the model
   fabricated law), no re-retrieval fuzziness (the row already names its law).
   Rejected: client posts back the answer card's passages (trust + coupling);
   hybrid-retrieve over the citations (fuzzy where an exact lookup exists).
2. **Stateless decide round-trip with a before-state concurrency guard.** The
   client returns the structured `ClauseDiff`; accept is one atomic conditional
   `UPDATE … WHERE clause_text = before.clauseText AND status = before.status`.
   Row changed since proposing → 409 (stale); double-accept → 409 (idempotent);
   row gone → 404. Rejected: a proposals table + decide-by-id (duplicates what the
   slice-4 audit record stores; a second write schema designed ahead of audit).
   Caveat, accepted for the demo tier: with no auth anywhere (M3 hardening), a
   crafted "proposal" could be self-accepted — the audit record (slice 4) is the
   mitigation tier, noted in DECISIONS.
3. **Accept carries `status: conflict → conforms`, human-approved atomically.**
   Sanctioned explicitly by the slice-1 invalidation rule's second arm ("carry a
   new, human-approved status applied atomically with the text edit"). The diff
   card renders the status transition as part of the diff so the human knowingly
   approves both. The LLM proposes **only** `{ revisedClauseText, rationale }`;
   the structured diff (after-status, citations = the row's
   `controllingCitations`) is assembled deterministically server-side — the model
   never authors citations or statuses here.
4. **Proposable rows = `status === 'conflict'` only** (422 otherwise). The killer
   action targets the conflicting clause; the schema's assessed⇒cited refine
   guarantees a conflict row has ≥1 controlling citation to ground the proposal.
5. **Register persistence lives in the existing pg store layer**
   (`src/retrieval/store/`): `003_register.sql` joins the single ordered
   migrations ledger; `register-store.ts` sits beside `chunk-store.ts`. The repo's
   convention quarantines all pg-backed runtime behind the one `#/retrieval`
   barrel that routes dynamically import; a parallel pg stack in `#/artifact`
   would duplicate client/migrate/testdb machinery and add a second runtime
   barrel. The **pure** artifact-level schemas (`ClauseDiff`) live in `#/artifact`
   (slice-1: the artifact domain "grows diff + audit logic beside it"). Revisit as
   an extracted `src/db` layer if the audit slice makes `store/` polyglot enough
   to warrant it.
6. **`/api/answer` reads the register from the DB** (loud, actionable failure when
   unseeded — never a silent fallback to the bundled fixture, which would mask
   setup mistakes and show pre-edit data after the first accept). `pnpm run
seed:register` loads the bundled `acmeRegister` idempotently and **never
   clobbers** an edited row (`ON CONFLICT DO NOTHING`).
7. **Fail-shape split mirrors the generator's:** operational failures (network,
   unparseable after one repair retry) **throw** → generic 500; a parseable but
   unusable proposal (text unchanged / empty / overlong) returns a **first-class**
   `{ kind: 'no_proposal', reason }` payload the UI renders honestly (the
   propose analog of refusal-as-first-class).

## Module layout

```
src/artifact/
  diff.ts                          # clauseDiffSchema (zod) + ClauseDiff type
  diff.test.ts

src/retrieval/store/
  migrations/003_register.sql      # register_artifacts + register_rows
  register-store.ts                # seedRegister / loadRegister / loadRow / applyAcceptedDiff
  register-store.test.ts           # testcontainers, like chunk-store.test.ts
  chunk-store.ts                   # += chunksByCitation(pool, path, cap)
src/retrieval/seed-register.ts     # CLI entry (pnpm run seed:register)

src/workbench/
  text-diff.ts                     # wordDiff(before, after): DiffSegment[] (LCS)
  propose/types.ts                 # DiffProposer seam, ProposeContext, RawProposal
  propose/prompt.ts                # buildProposeMessages + RESPONSE_JSON_SCHEMA + parseProposal
  propose/binding.ts               # BindingDiffProposer (env.AI; 2 attempts + repair note)
  propose/fake.ts                  # FakeDiffProposer (deterministic; offline demo)
  assemble-diff.ts                 # guards + buildClauseDiff + assembleDiffPayload
  types.ts                         # += DiffSegment, DiffCardPayload, ProposeResponse,
                                   #    DecideRequest/Response; AnswerCardPayload += artifactId

src/components/workbench/
  diff-card.tsx                    # presentational: word diff, status change, rationale,
                                   #   law citations + expandable passages, accept/reject
  propose-fix.tsx                  # smart flow: propose → card → decide → terminal states
  impact-panel.tsx                 # conflict rows render <ProposeFix/>

src/routes/api/
  propose.ts                       # POST /api/propose
  decide.ts                        # POST /api/decide
  answer.ts                        # register read: acmeRegister → loadRegister(pool)
```

`#/workbench` stays client-bundle-safe: the propose adapters import only **types**
from `#/retrieval` (`AiRunner`) and have no pg/node runtime imports.

## Data contracts

```ts
// #/artifact — the pure, auditable change (zod; decide re-validates it)
type ClauseDiff = {
  artifactId: string
  rowId: string
  before: { clauseText: string; status: ConformanceStatus }
  after: { clauseText: string; status: ConformanceStatus }
  citations: CitationPath[] // the law grounding the change (≥1 when after is assessed)
  rationale: string // model-authored, human-reviewed
}
// refines: after.clauseText !== before.clauseText; assessed-after ⇒ citations ≥ 1

// #/workbench — the view-model
type DiffSegment = { type: 'same' | 'del' | 'ins'; text: string }
type DiffCardPayload = {
  kind: 'proposed'
  clauseRef: string
  diff: ClauseDiff
  textDiff: DiffSegment[] // word-level LCS, server-computed (D23: thick server)
  citations: { citation: string; sourceUrl: string }[] // deduped, display + provenance
  lawPassages: CardPassage[] // the evidence the model saw, expandable in the card
}
type ProposeResponse =
  | DiffCardPayload
  | { kind: 'no_proposal'; reason: 'unchanged' | 'invalid' }

type DecideRequest = { decision: 'accept' | 'reject'; diff: ClauseDiff }
type DecideResponse = {
  decision: 'accept' | 'reject'
  applied: boolean // true only for an accept that wrote
  row?: {
    rowId: string
    clauseRef: string
    clauseText: string
    status: ConformanceStatus
  }
}
```

## Persistence (`003_register.sql`)

```sql
CREATE TABLE IF NOT EXISTS register_artifacts (
  artifact_id     text PRIMARY KEY,
  title           text NOT NULL,
  jurisdiction    text NOT NULL,
  version         text NOT NULL,
  synthetic       boolean NOT NULL,
  provenance_note text NOT NULL
);
CREATE TABLE IF NOT EXISTS register_rows (
  artifact_id           text NOT NULL REFERENCES register_artifacts(artifact_id) ON DELETE CASCADE,
  row_id                text NOT NULL,
  position              int  NOT NULL,           -- preserves fixture display order
  clause_ref            text NOT NULL,
  clause_text           text NOT NULL,
  controlling_citations jsonb NOT NULL,          -- CitationPath[], zod-validated on load
  status                text NOT NULL CHECK (status IN ('conforms','conflict','not_assessed')),
  notes                 text,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (artifact_id, row_id)
);
```

- `loadRegister` reconstructs a `ComplianceRegister` and **`.parse`s it** — corrupt
  rows fail loudly (the slice-1 "loud, never silent" principle extended to reads).
- `applyAcceptedDiff` → `'applied' | 'stale' | 'missing'` discriminated result;
  single conditional `UPDATE … RETURNING`, `updated_at = now()`.
- `seedRegister` inserts artifact + rows with `ON CONFLICT DO NOTHING` — re-seeding
  never overwrites accepted edits.

## chunksByCitation semantics

`chunksByCitation(pool, path, cap)` — `WHERE instrument = $1 AND section = $2`,
then the bidirectional `subsectionPath`-prefix filter in JS (chunks at or below the
cited subsection, plus broader parent chunks that contain it), ordered by
`subsection_path` then `chunk_id` (deterministic), capped (default 6). Zero chunks →
422 from the route ("law text for the controlling citations is not indexed — run
`pnpm run index:corpus`").

## The propose step

- **Prompt:** system message frames the task (minimal revision of one SOP clause to
  conform to the quoted regulation text; preserve the clause's voice; change no more
  than necessary; respond JSON `{ revisedClauseText, rationale }`); user message
  carries the clause (`clauseRef` + text) and the law passages (citation + heading +
  body). `response_format: json_schema` like the generator; one repair retry, then
  throw (operational, not a refusal-analog).
- **Guards (deterministic, post-parse):** whitespace-normalized `revisedClauseText`
  must differ from the current clause (`'unchanged'`), be non-empty and ≤ 800 chars,
  rationale non-empty (`'invalid'`). Guards return `no_proposal`, never throw.
- **`FakeDiffProposer`** (offline demo, `FAKE_AI=1`): swaps the first number in the
  clause for the first number in the top law passage (the seeded
  `ack-timeline` row demos "20 calendar days" → "15"), else appends a conformance
  sentence naming the citation; `mode: 'unchanged'` echoes the clause to exercise
  the guard path. Deterministic, credential-free.

## Routes

Both follow the `/api/answer` pattern: worker-only deps dynamically imported inside
the handler; generic 500s with the real error `console.error`-logged; specific
actionable 4xx messages for request-state errors (no secrets in any of them).

- **`POST /api/propose`** `{ artifactId, rowId }` → load row (404 unknown) → must be
  `conflict` (422) → `chunksByCitation` per controlling citation (422 if none) →
  proposer (fake vs binding per `FAKE_AI`) → guards → `ProposeResponse`.
- **`POST /api/decide`** `{ decision, diff }` → zod-validate `diff` inside the
  dynamic import (the route tree stays schema-free, per the answer-route precedent)
  → reject: no DB touch, `{ decision: 'reject', applied: false }` → accept:
  `applyAcceptedDiff` → applied 200 / stale 409 / missing 404.
- **`/api/answer`**: `assemblePayload(question, result, await loadRegister(pool))`;
  unseeded register → 500, log says `run pnpm run seed:register`.

## UI

`ImpactPanel` renders `<ProposeFix artifactId rowId clauseRef/>` under each
`conflict` row (`artifactId` is added to the answered `AnswerCardPayload`).
`ProposeFix` owns the flow with two `useMutation`s (the page's established
pattern):

```
[Propose fix]                                  (idle)
  → "Drafting a conforming revision…" skeleton (proposing)
  → DiffCard                                   (proposed)
      §1.2 Claim acknowledgement     conflict → conforms
      We acknowledge receipt of a claim within ~~20~~ ++15++ calendar days of notice.
      Why: §2695.5(e)(1) requires acknowledgment within 15 calendar days…
      Grounded in: 10 CCR § 2695.5(e)(1) ↗ (expandable passage)
      [Accept — write to register]  [Reject]
  → accepted: confirmation + the updated clause + new status badge
  | rejected: "Rejected — nothing was written."
  | stale 409 / errors: alert + re-propose
  | no_proposal: honest "couldn't draft a usable revision" note + retry
```

- `DiffCard` is purely presentational (payload + two callbacks). Deletions render
  as struck-through destructive-toned spans, insertions as emerald-toned marks —
  consistent with the impact panel's status colors; the status transition is shown
  beside the clause ref so accepting visibly approves both.
- The impact rows above the flow keep their as-answered snapshot (honest: that's
  what the answer was computed against); the accepted state is confirmed inside the
  flow card, and the next question reflects the new register.

## Testing (TDD; `pnpm test` / `pnpm check`)

- `diff.test.ts` — schema invariants (unchanged-text rejected; assessed-after
  without citations rejected; round-trip).
- `register-store.test.ts` (testcontainers) — seed → load round-trips the fixture
  (order included); idempotent re-seed preserves edits; `applyAcceptedDiff`
  applied/stale/missing arms; status + text written atomically.
- `chunk-store.test.ts` — `chunksByCitation`: exact, chunk-narrower,
  chunk-broader, section mismatch excluded, deterministic order, cap.
- `text-diff.test.ts` — equal / insert / delete / replace / merged runs / empty.
- `propose/*` — prompt includes clause + passages; parser accepts valid & rejects
  malformed (repair retry path on the binding proposer with a mocked `AiRunner`);
  fake proposer number-swap + unchanged mode.
- `assemble-diff.test.ts` — guards (`unchanged` / `invalid`); ClauseDiff built with
  `conforms` + row citations; payload dedupes citation links; word-diff embedded.
- Component tests (jsdom) — `DiffCard` rendering + callbacks; `ProposeFix` full
  flow against a mocked `fetch` (propose → accept, reject, 409, `no_proposal`,
  network error); `ImpactPanel` shows the button only on conflict rows;
  `AnswerCard`/`ImpactPanel` test renders gain a `QueryClientProvider` wrapper.
- Routes stay thin; no workerd tests (consistent with `/api/answer`) — manual
  verification via `pnpm dev` with `FAKE_AI=1` against the local pgvector store.

## DECISIONS.md / README / CLAUDE.md

- **D24** — HITL diff surface: server-grounded propose (law fetched by citation, not
  client-supplied), stateless decide with before-state optimistic concurrency,
  human-approved `conflict → conforms` carried atomically, register persistence in
  the store layer + DB-read in `/api/answer`, first-class `no_proposal`, trust
  caveats deferred to the audit slice + M3 hardening.
- README: tick the roadmap box; local-dev gains `seed:register` and the
  propose/accept walkthrough.
- CLAUDE.md: status + commands updated.

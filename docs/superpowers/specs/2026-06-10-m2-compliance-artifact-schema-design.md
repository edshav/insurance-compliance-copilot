# Structured compliance-artifact schema (the compliance register) — design

**Status:** design approved, pre-implementation
**Date:** 2026-06-10
**Roadmap slice:** M2 → "Structured compliance-artifact schema (register row / SOP
clause)" ([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D6 (generative UI + HITL: the agent proposes a diff to a
_structured artifact_), D8 (domain folders + import-boundary rule), D12 (CA corpus:
§790.03 + 10 CCR §2695), D13 (section-level citation metadata),
[docs/spec.md](../../spec.md) (the killer action)

## Context & scope

M1 shipped the retrieval backend: `answerQuestion()` returns a `GroundedAnswer` —
either `{ kind: 'answered', answer, claims }` (each `GroundedClaim` carrying
`{ text, citation, quote, chunkId }`) or `{ kind: 'refused', reason }`. M2 is the
**review workbench** that sits on top: cited answer cards, a human-approved **diff to a
structured artifact**, an audit trail, and MCP tool exposure.

This is the **first M2 slice** and the data foundation the rest of M2 references — the
diff (slice 3), the audit record (slice 4), and the answer card's "impact view"
(slice 2) all read the artifact. Per the brainstorming session it is deliberately
**DB-free**: a Zod schema, a committed seed fixture, and offline validation. No
persistence, no UI, no diff, no audit, no MCP — each of those is its own later slice.

### Locked decisions (from the brainstorming session)

1. **The v1 artifact is a _compliance register_** — a table of rows
   `{ clauseRef, clauseText, controllingCitations, status, notes }` — not a nested SOP
   document and not a register-over-SOP pair. Matches the spec's "the diff lands on a
   structured artifact (a register row, a schedule field)" most literally; the diff
   (slice 3) most often edits a row's `clauseText` to conform to a cited reg, so the
   register still carries clause prose without a separate SOP document.
2. **Slice boundary = schema + seed fixture only.** Reads (slice 2) load the bundled
   fixture; Postgres persistence + the audit table land together in slice 3, when the
   first _write_ happens — so the DB schema is designed once, coupled to the audit table
   it lives beside. Workers' stateless isolates (D10) mean a static register is read
   fine from a bundled JSON fixture; only writes need externalized state.
3. **Conformance status is a 3-value single category:** `conforms | conflict |
not_assessed`. The three are values of one axis (the conformance-assessment outcome);
   `not_assessed` names the absence of an assessment without smuggling in a separate
   workflow/review axis (the rejected "unreviewed"). `unknown` is intentionally left
   free for a possible future _indeterminate-after-assessment_ outcome.
4. **Citations are structured `CitationPath`, not formatted strings** — reusing
   `citationPathSchema` from `#/shared`. Validatable against the corpus, filterable by
   section for the impact view, and rendered for display via the existing
   `formatCitation`. A row maps to _law at citation granularity_ (`§2695.7(b)(1)`), not
   to an internal retrieval `chunkId`, keeping the artifact decoupled from retrieval
   internals.

## Module layout

A new `src/artifact/` domain folder (D8), sibling to `src/ingest` / `src/retrieval` /
`src/shared`:

```
src/artifact/
  register-schema.ts            # Zod schemas + inferred types
  index.ts                      # public surface (#/artifact)
  fixtures/
    acme-first-party-sop.json   # committed, hand-authored seed register
  register-schema.test.ts       # schema unit tests (round-trip, enum, invariants)
  seed.validate.test.ts         # validates the fixture + cross-checks citations
                                #   resolve against corpus/ca/structured/*.json
```

- `package.json` `imports` gains `"#/artifact": "./src/artifact/index.ts"` (mirroring
  the existing `#/shared` / `#/ingest` entries; the `#/*` catch-all already resolves
  deep paths but the explicit entry names the public surface).
- The schema lives in the `artifact` domain, **not** `#/shared`: it is workbench-local
  and will grow diff + audit logic beside it. It _imports_ `CitationPath` /
  `citationPathSchema` from `#/shared` (the cross-cutting citation vocabulary), the same
  way `src/retrieval` imports shared types.
- The D8 import-boundary lint rule's existing `src/**` override covers the new domain
  (consumers import `#/artifact`, not `#/artifact/register-schema`); verified green at
  implementation time.
- `package.json` `scripts` gains `"validate:register": "vitest run
src/artifact/seed.validate.test.ts"`, mirroring `validate:corpus` / `validate:chunks`.

## Data contract

```ts
// reuses citationPathSchema / CitationPath from #/shared
type ConformanceStatus = 'conforms' | 'conflict' | 'not_assessed'

type RegisterRow = {
  id: string // stable within a register, e.g. "ack-timeline"
  clauseRef: string // human label, e.g. "§1.2 Claim acknowledgement"
  clauseText: string // the insurer's SOP/policy prose — what a diff edits
  controllingCitations: CitationPath[] // 1+; may span Ins. Code §790.03 AND 10 CCR §2695
  status: ConformanceStatus
  notes?: string // reviewer rationale
}

type ComplianceRegister = {
  artifactId: string // "acme-first-party-claims-sop"
  title: string // "ACME Mutual — First-Party Claims-Handling SOP"
  jurisdiction: 'CA' // z.literal('CA'), parallel to CitationPath.jurisdiction
  version: string
  synthetic: true // honesty flag — never a real insurer filing
  provenanceNote: string // the disclaimer, carried in the artifact itself
  rows: RegisterRow[]
}
```

### Invariants expressed in the schema (not just documented)

- **Assessed rows must cite.** A `conforms` or `conflict` row must carry at least one
  controlling citation (a `.refine` on the row) — you cannot judge conformance against
  nothing. A `not_assessed` row may have zero citations (the "unmapped clause" case) or
  some (mapped-but-not-yet-judged).
- **Row ids are unique within a register** (a `.superRefine` on the register), so a row
  id is a stable diff/audit target in later slices.
- `clauseRef` / `clauseText` / `artifactId` / `title` / `version` / `provenanceNote` are
  non-empty (`z.string().min(1)`); `synthetic` is `z.literal(true)`.

**"Mapped" and "assessed" are orthogonal axes.** Whether a clause is _mapped_ is read
from `controllingCitations.length` (0 = unmapped); whether it is _assessed_ is read from
`status` (`conforms`/`conflict` = assessed, `not_assessed` = not). `not_assessed`
therefore deliberately covers both "unmapped, unassessed" (zero citations) and "mapped,
awaiting judgment" (one or more citations) — the **same value on the assessment axis**,
differing only on the mapping axis, which has its own representation. Do **not** add an
`unmapped` status: a clause is both unmapped _and_ unassessed, so one field cannot hold
both axes without conflating them. A derived predicate recovers the distinction wherever a
later slice needs it:

```ts
const isUnmapped = (r: RegisterRow) =>
  r.status === 'not_assessed' && r.controllingCitations.length === 0
```

`provenanceNote` bakes the honesty into the data: the SOP prose is fabricated for
demonstration, the controlling citations are real CA law, and the conformance judgments
are illustrative — not legal advice.

### Status semantics — a stored judgment, not a derived cache

`status` is a **recorded conformance assessment** (the agent proposes it; a human
approves — D6 HITL), not a value computed on read. Conformance is a judgment, not a
property that can be cheaply or deterministically recomputed from `clauseText` +
`controllingCitations` — and the workbench's whole purpose is to capture a
human-signed-off determination with an audit trail. So `status` is correctly
**persisted**, not derived.

A stored assessment is implicitly **bound to the version of `clauseText` it judged.** In
this slice the register is static, so `status` and `clauseText` are trivially consistent
and cannot drift; the binding only becomes load-bearing once `clauseText` is mutable.

**Invalidation rule (a slice-3 / diff-application constraint, recorded here so the diff is
designed against it).** When an accepted diff mutates a row's `clauseText`, the prior
assessment no longer describes the new text. The diff must **neither** silently keep the
stale `status` **nor** auto-flip it — auto-deciding conformance would bypass the human
approval that is the project's centerpiece (D6). The accepted change must either reset
`status` to `not_assessed` (re-review pending) or carry a new, human-approved status
applied atomically with the text edit; the transition is recorded in the audit trail
(slice 4). **Assessment provenance** (e.g. `assessedAt`, the `clauseText` version judged,
`assessedBy`) is **deferred to the slice-3 persistence + audit schema**, where it lives
beside the audit table — not added to the static slice-1 fixture (YAGNI). Slice 1 carries
no provenance because nothing mutates and nothing has yet been assessed by this system.

## The seed scenario (`fixtures/acme-first-party-sop.json`)

A fabricated insurer's first-party claims-handling SOP — ~6–8 rows mapped to **real**
§2695 / §790.03 citations, deliberately seeded with a mix of statuses so the demo has
genuine conflicts to find (slice 2) and diff (slice 3). Illustrative rows:

| clause (fabricated SOP text)                            | controlling cite                               | status       |
| ------------------------------------------------------- | ---------------------------------------------- | ------------ |
| "Claims acknowledged within 20 days of notice."         | 10 CCR §2695.5(e)(1) _(reg requires 15)_       | conflict     |
| "We respond to claimant communications within 15 days." | 10 CCR §2695.5(e)(2)                           | conforms     |
| "Accept or deny within 40 days of proof of claim."      | 10 CCR §2695.7(b)                              | conforms     |
| "Denial letters cite the policy provision relied upon." | 10 CCR §2695.7(b)(1); Ins. Code §790.03(h)(13) | conflict     |
| "Payment issued within 30 days of acceptance."          | 10 CCR §2695.7(h)                              | conforms     |
| (a clause with no mapped controlling provision)         | —                                              | not_assessed |

The exact reg numbers and subsection letters are **verified against the committed
corpus** during implementation, and `seed.validate.test.ts` enforces that every citation
resolves to a real corpus node — the fixture cannot reference law that does not exist.

**Honesty note (carry into the build).** The harness checks the fixture's _internal
self-consistency_ (schema validity, citation existence), not the _legal correctness_ of
the conformance judgments. The `conforms` / `conflict` calls are illustrative and need a
human spot-check before the demo leans on them; they are not asserted as legal fact. This
is the same self-consistency-≠-fidelity caveat that governs corpus acquisition.

## Validation & testing (offline — no DB, no network)

Mirrors M1's `*.validate.test.ts` pattern; everything runs under `pnpm test`.

- **`register-schema.test.ts`** — `ComplianceRegister` round-trips a valid object; the
  status enum rejects unknown values; the "assessed ⇒ ≥1 citation" refine rejects a
  `conflict` row with no citations and accepts a `not_assessed` row with none; the
  unique-row-id refine rejects duplicate ids; `synthetic: false` is rejected.
- **`seed.validate.test.ts`** — the committed fixture parses against
  `complianceRegisterSchema`; **and** every `controllingCitations` entry resolves against
  the corpus. Resolution compares **structured citation paths** (instrument + section +
  `subsectionPath`), not formatted strings, to avoid `§ 2695` vs `§2695` formatting
  drift: walk each `corpus/ca/structured/*.json` document's node tree, collect a set of
  canonical path keys, and assert each row citation's key is a member.

## Error handling — a principle, not just plumbing

**Validation failure is loud, never silent.** A fixture that fails the schema, or cites
law absent from the corpus, fails `validate:register` (and therefore `pnpm check` / CI) —
it is never coerced into a "best-effort" partial register. The committed seed is a fixed,
validated artifact, exactly like the committed corpus chunks. This keeps the data
foundation trustworthy for every slice built on it.

## Deliberately out of scope (each a later M2 slice)

- **Postgres persistence** — the `003_register.sql` migration, the register store, and a
  `seed:register` loader land in slice 3 (the first write), coupled to the audit table.
- **The answer card / impact view** — slice 2 (it _reads_ this schema).
- **The diff + accept/reject surface** — slice 3 (the first mutation; HITL is the
  default, D6).
- **The audit record** — slice 4 (change + citations + decision).
- **MCP tool exposure** — slice 5.
- **A nested SOP document / register-over-SOP** — the rejected v1 artifact shapes;
  additive later if a clause needs structure richer than `clauseText`.

## Open implementation-time questions (resolved during writing-plans / build)

- Whether `seed.validate.test.ts` reads the fixture + corpus via `fs` (as the existing
  corpus validators do) or via JSON import — lean `fs`, matching M1's validators.
- Final clause wording and exact subsection letters in the seed — drafted against the
  real §2695 / §790.03 text at build time, then human-spot-checked per the honesty note.
- Whether `index.ts` exposes a thin `parseRegister(json)` helper or only the schemas
  (consumers call `.parse`) — lean schemas-only, mirroring `#/shared`; revisit if slice 2
  wants the helper.

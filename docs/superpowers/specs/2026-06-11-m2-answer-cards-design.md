# Generative-UI answer cards (cited passage + source links + impact view) — design

**Status:** design approved, pre-implementation
**Date:** 2026-06-11
**Roadmap slice:** M2 → "Generative-UI answer cards (cited passage + source links +
impact view)" ([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D3 (query-complexity gate), D6 (generative UI + HITL), D8
(domain folders + import-boundary rule), D10/D11 (Workers runtime; co-located Workers
AI), D13 (section-level citations), D16/D17 (React + Tailwind/shadcn; **TanStack AI
streaming deferred to M3**), [docs/spec.md](../../spec.md) (the answer card is step 2 of
the killer action)

## Context & scope

M1's pipeline is complete: `answerQuestion()` routes a query through the complexity gate
(cheap path or agentic loop) and returns an `AgenticResult` —
`{ answer: GroundedAnswer, route: RouteDecision, iterations }`, where an answered
`GroundedAnswer` carries verified `GroundedClaim`s (`{ text, citation, quote, chunkId }`)
and the refusal arm carries a typed `RefusalReason`. The M2 slice-1 artifact schema
landed: `#/artifact` exports `complianceRegisterSchema` plus the committed
`acme-first-party-sop.json` seed, whose rows carry structured `controllingCitations` —
designed for exactly this slice's impact view.

This slice builds **the first product surface**: a workbench page where a reviewer asks a
question and gets a rendered answer card — the grounded answer, its claims, each claim's
cited passage with a link to the official source text, and an **impact view** showing
which register clauses the cited law touches ("which rules a procedure touches",
[docs/spec.md](../../spec.md)). Refusals render as a first-class card, not an error.

Per D17 the TanStack AI **streaming** surface is M3; the M2 card renders a complete
(non-streamed) result. "Generative UI" here means the server produces a **structured card
payload — component props, not prose** — which is precisely the shape the M3 streaming
agent will later emit as a tool-call result; the components carry over unchanged, only
the transport changes.

### Locked decisions (from the brainstorming session)

1. **Full-path slice.** A real `POST /api/answer` Worker route running the gate-aware
   pipeline (pg over Hyperdrive + Workers AI) **plus** the card UI. Not UI-over-fixtures,
   not fakes-only — the HITL diff slice builds on a live surface. Offline dev still works
   (`FAKE_AI` dev var, below).
2. **Thick server view-model (Approach A).** The route assembles one typed
   `AnswerCardPayload` server-side: claims joined to their evidence passages (full text +
   source URL), route metadata, and impact rows. The client is purely presentational.
   Rejected: thin-server/client-join (matching logic would ship to the browser and be
   duplicated by the MCP slice); `createServerFn` RPC (the repo's proven pattern is a
   file-route handler; a plain HTTP route is curl-able and shareable with MCP).
3. **`env.AI` binding adapters** for embed / rerank / generate / loop-reason in-Worker
   (co-located inference per D11; no account-wide API token deployed as a secret). The
   REST `WorkersAi*` classes remain for the CLI scripts.
4. **Register from the committed fixture.** The impact view reads
   `acme-first-party-sop.json` via static import — schema-validated in CI, zero
   persistence. Persistence lands with the first write (HITL diff slice), per the slice-1
   design.
5. **Impact matching is bidirectional citation-prefix overlap** (semantics below), a pure
   function, computed server-side.
6. **The workbench page replaces the scaffold placeholder at `/`.** The product is the
   workbench; there is no separate landing page to maintain.
7. **Record D23** in DECISIONS.md (view-model-as-generative-UI-contract, binding
   adapters, impact semantics, streaming still M3).

## Module layout

```
src/workbench/                      # new D8 domain folder (#/workbench)
  types.ts                          # AnswerCardPayload, CardClaim, CardPassage, ImpactRow
  impact.ts                         # matchImpact() — pure citation-overlap matching
  assemble.ts                       # AgenticResult + register → AnswerCardPayload
  index.ts                          # public surface
  impact.test.ts
  assemble.test.ts

src/retrieval/
  embedder/binding.ts               # BindingEmbedder (env.AI), + test
  reranker/binding.ts               # BindingReranker, + test
  generate/binding.ts               # BindingGenerator, + test
  loop/reasoner/binding.ts          # BindingLoopReasoner, + test

src/components/workbench/
  answer-card.tsx                   # card shell: answer prose, route badge, sections
  claim-item.tsx                    # claim + citation badge; collapsible passage view
  impact-panel.tsx                  # affected clauses, status badges, empty state
  refusal-card.tsx                  # per-reason copy; visually distinct; route badge
  question-form.tsx                 # input + sample-question chips + submit
  *.test.tsx                        # first component tests in the repo

src/components/ui/                  # shadcn copy-ins added: card, badge, collapsible,
                                    #   input, skeleton, alert

src/routes/
  index.tsx                         # replaced: the workbench ask surface
  api/answer.ts                     # POST /api/answer
```

- `package.json` `imports` gains `"#/workbench": "./src/workbench/index.ts"`; the D8
  boundary rule gains the new domain. `src/workbench` imports **types** from
  `#/retrieval`, `#/artifact`, `#/shared`; routes/components import `#/workbench`.
- Binding adapters live beside their REST siblings inside `src/retrieval` (they implement
  the same `Embedder` / `Reranker` / `Generator` / `LoopReasoner` interfaces) and are
  exported from `#/retrieval`.

## Data contract (`src/workbench/types.ts`)

```ts
type CardPassage = {
  chunkId: string
  citation: string // display string, e.g. "10 CCR § 2695.5(e)(1)"
  heading: string | null
  text: string // full chunk body — the "cited passage"
  sourceUrl: string // official source (leginfo / Cornell LII)
}

type CardClaim = {
  text: string
  citation: string
  quote: string // the verified supporting span (exists in the passage)
  chunkId: string // joins to CardPassage
}

type ImpactRow = {
  rowId: string // register row id — the future diff/audit target
  clauseRef: string
  clauseText: string
  status: ConformanceStatus // conforms | conflict | not_assessed
  matches: Array<{
    claimCitation: string // formatted, as displayed on the claim
    controllingCitation: string // formatted from the row's CitationPath
    precision: 'exact' | 'claim-narrower' | 'claim-broader'
  }>
}

type CardRoute = {
  complexity: 'cheap' | 'complex'
  signals: string[]
  iterations: number
}

type AnswerCardPayload =
  | {
      kind: 'answered'
      question: string
      answer: string
      claims: CardClaim[]
      passages: CardPassage[] // the evidence set the generator actually saw
      impact: ImpactRow[]
      route: CardRoute
    }
  | {
      kind: 'refused'
      question: string
      reason: RefusalReason
      detail?: string
      route: CardRoute
    }
```

### Two additive M1 extensions (the only pipeline touches)

1. **`CitedPassage` gains `sourceUrl: string`** — projected from `chunk.source.url` in
   `toCitedPassages()`. Inert for generation prompts (the generator reads
   citation/heading/text); it is provenance for display. Existing constructors of
   `CitedPassage` (fakes, tests) gain the field.
2. **`AgenticResult` gains `passages: CitedPassage[]`** — the exact post-cap evidence set
   handed to the final `generate` call (cheap path: the reranked hits via
   `toCitedPassages`; loop: `topHits(accumulated, contextCap)`). Today this set is
   computed and discarded; returning it is what makes "cited passage + source links"
   assemblable without re-fetching, and M3's faithfulness evals need _exactly_ the
   passages the generator saw.

`assemble.ts` joins claims → passages by `chunkId`. The join is total by construction
(verified claims derive their `chunkId` from the passage where the quote was found); if a
passage is ever missing anyway, the claim renders without an expandable passage rather
than being dropped — never silently discard a verified claim.

## Impact matching semantics (`src/workbench/impact.ts`)

```ts
matchImpact(claimCitations: CitationPath[], register: ComplianceRegister): ImpactRow[]
```

- **Match rule:** two citation paths match when `instrument` and `section` are equal
  **and** one `subsectionPath` is a prefix of the other — in either direction:
  - claim `2695.5(e)(1)` vs row `2695.5(e)` → match, `claim-narrower`
  - claim `2695.5` vs row `2695.5(e)(2)` → match, `claim-broader`
  - identical paths → `exact`
- Claim citation strings are parsed with `parseCitation` from `#/shared` (they were
  produced by `formatCitation` during ingest, so they round-trip by construction); a
  defensive try/catch **skips** an unparseable citation rather than failing the card.
- **Sort:** `conflict` rows first, then `not_assessed`, then `conforms`; ties by
  `clauseRef`. Rows with no match are excluded (the panel has an explicit empty state).
- Refusals have no claims → no impact computation; the refusal card has no impact panel.

## Route: `POST /api/answer` (`src/routes/api/answer.ts`)

File-route server handler, the proven [retrieve.ts](../../../src/routes/api/retrieve.ts)
pattern — worker-only deps (`cloudflare:workers`, pg via `#/retrieval`) dynamically
imported **inside** the handler.

- **Request:** `{ question: string }`, zod-validated — non-empty after trim, length-capped
  (~500 chars). 400 with a JSON error on violation.
- **Wiring:** binding adapters over `env.AI` (models mirror the REST defaults:
  `@cf/baai/bge-m3` embed — the index's embedder, so query vectors match;
  `@cf/baai/bge-reranker-base`; `@cf/meta/llama-3.1-8b-instruct` generate + reason) +
  `createPool(env.HYPERDRIVE.connectionString)` → `answerQuestion(question, deps)` where
  `deps.retrieve` closes over `retrieve(pool, …)` and `deps.generate` over
  `generateAnswer` — the same composition the CLI scripts use → `assemblePayload(result,
question, register)` with the statically imported fixture → JSON `AnswerCardPayload`.
  Pool closed in `finally`.
- **`FAKE_AI=1`** (a `.dev.vars` / `wrangler.jsonc` var) swaps in the existing
  `Fake*` adapters so `pnpm dev` answers offline against a locally indexed store
  (`EMBEDDER=fake` index) with no creds or billing. Regenerate `cf-types` after the
  `wrangler.jsonc` edit.
- **Errors:** handler try/catch → `{ error }` JSON with a **safe, generic message** —
  this is a product surface, not the dev probe; no stack traces, adapter URLs, or creds
  in responses. The real error is `console.error`-logged for `wrangler tail`.
- Binding adapters take a minimal structural type (`{ run(model, inputs): Promise<unknown> }`),
  not the generated `Ai` type, so `src/retrieval` stays unit-testable in plain vitest and
  the adapters are trivially mockable. They reuse the exported parse helpers where the
  shapes align (the binding returns the REST wrapper's inner `result` directly — exact
  reuse vs. a thin re-wrap is an implementation-time call).

## Page + card UI

`/` becomes the workbench ask surface: `QuestionForm` (input + 2–3 hardcoded
sample-question chips from the fixture domain — at least one that trips the complex
route, e.g. a two-section comparison, so the route badge demos both paths) →
`useMutation` (TanStack Query, already integrated) → states: idle / loading `skeleton` /
`AnswerCard` or `RefusalCard` / error `alert` with retry.

```
┌─ AnswerCard ────────────────────────────────────────────┐
│ "Within how many days must we acknowledge a claim?"     │
│ [path: cheap]                                  [1 iter] │
│                                                         │
│ Answer prose synthesized from verified claims…          │
│                                                         │
│ Claims                                                  │
│ ┌─────────────────────────────────────────────────────┐ │
│ │ ▸ Acknowledgment within 15 days  [10 CCR §2695.5(e)]│ │
│ │   ── expanded (collapsible) ────────────────────────│ │
│ │   …full passage text with the verified ❝quote❞      │ │
│ │   visually marked…                                  │ │
│ │   § heading · source: official text ↗ (sourceUrl)   │ │
│ └─────────────────────────────────────────────────────┘ │
│                                                         │
│ Impact — affected SOP clauses                           │
│ ┌─────────────────────────────────────────────────────┐ │
│ │ [CONFLICT] §1.2 Claim acknowledgement               │ │
│ │ "We acknowledge…within 20 calendar days…"           │ │
│ │ matched: §2695.5(e)(1) ↔ §2695.5(e)(1) (exact)      │ │
│ └─────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────┘
```

- **Quote highlighting:** locate the claim's `quote` in the passage `text` (the verifier
  guarantees it exists, post-normalization) and wrap it in a `<mark>`-styled span; if the
  normalized-whitespace match fails to locate cleanly, render the passage unhighlighted
  with the quote shown beneath — degrade visibly, never crash the card.
- **Status badges:** `conflict` → destructive, `conforms` → success-toned, `not_assessed`
  → neutral/muted.
- **`RefusalCard`:** per-reason friendly copy (`no_retrieval`, `below_relevance_floor`,
  `model_refused`, `no_verified_claims`), visually distinct (alert styling), route badge
  shown — a refusal is a centerpiece behavior rendered first-class, not an error state.
- **Impact empty state:** "No register clauses are mapped to the cited sections."

## Error handling — principles

- **Never a silent failure:** route errors are logged server-side and surface client-side
  as a retryable alert; assembly never coerces a partial card (a missing join degrades
  per-claim, visibly).
- **Refusal ≠ error:** the refused arm is a 200 with a `kind: 'refused'` payload.
- **Latency honesty:** the complex path is multi-round LLM work, seconds-long,
  un-streamed in M2 — the loading state says so ("consulting the regulations…"). This is
  exactly what M3's streaming surface improves; noted in D23.

## Testing (TDD; all under `pnpm test` / `pnpm check`)

- **`impact.test.ts`** — exact / claim-narrower / claim-broader matches; instrument and
  section mismatches don't match; sort order (conflict → not_assessed → conforms, then
  clauseRef); non-matching rows excluded; unparseable claim citation skipped without
  throwing; works against the real fixture (import it).
- **`assemble.test.ts`** — answered arm: claims joined to passages by chunkId, sourceUrl
  present, route metadata threaded; refused arm: reason/detail threaded, no impact;
  missing-passage degradation keeps the claim.
- **Binding adapter tests** — mocked `run()`, mirroring the existing REST
  `workers-ai.test.ts` suites (shape parsing, error propagation).
- **M1 extension tests** — `toCitedPassages` projects `sourceUrl`; cheap + loop paths of
  `answerQuestion` return the passages handed to `generate` (assert via injected fake).
- **Component tests** (first in the repo; Testing Library + jsdom already configured) —
  `AnswerCard` renders answer, claims, citation badges, source-link hrefs; collapsible
  expands to passage with quote marked; `ImpactPanel` badges + empty state; `RefusalCard`
  copy per reason; `QuestionForm` submit → loading → rendered card with a mocked
  mutation.
- **Route handler:** kept thin (validation + wiring + assembly call); no automated
  workerd test in this slice (consistent with the probe route) — verified manually via
  `pnpm dev` with `FAKE_AI=1` and with real bindings.

## DECISIONS.md + README

- **D23 — M2 answer-card surface:** thick server view-model (`AnswerCardPayload`) as the
  generative-UI contract the M3 streaming agent will emit; `env.AI` binding adapters
  in-Worker (REST adapters retained for CLI scripts); impact = bidirectional
  citation-prefix matching over the seeded register; non-streamed render explicitly
  accepted for M2 (streaming is M3, D17).
- README roadmap: tick the slice checkbox in the PR; refresh the local-development
  section's route list (`/api/answer`, the workbench page, `FAKE_AI`).

## Deliberately out of scope (each a later M2/M3 slice)

- **HITL diff propose + accept/reject** — next slice; the impact panel's `rowId` is its
  entry point.
- **Audit record** — after the diff slice.
- **MCP tool exposure** — reuses `assemblePayload` / the route's composition.
- **TanStack AI streaming + Gemini loop substrate** — M3 (D17/D18); the payload shape is
  the contract that makes it a transport swap.
- **Register persistence** — with the first write (diff slice), per the slice-1 design.
- **Auth/rate limiting on `/api/answer`** — M3 hardening.

## Open implementation-time questions (resolved during writing-plans / build)

- Whether binding adapters can reuse the REST parse helpers verbatim or need a thin
  inner-result re-wrap (the binding returns the unwrapped result object).
- Exact quote-highlight matching strategy (the verifier's normalization is the
  reference — reuse its normalize function rather than reimplementing).
- Sample-question wording on the chips (drafted against the fixture rows at build time).
- Whether `ConformanceStatus` / register types re-exported through `#/workbench` or
  imported by components from `#/artifact` directly — lean re-export, keeping components
  on one import.

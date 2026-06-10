# Agentic retrieval loop + query-complexity gate — design

**Status:** design approved, pre-implementation
**Date:** 2026-06-09
**Roadmap slice:** M1 → "Agentic retrieval loop + query-complexity gate"
([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D3 (the gate rule + loop, locked up front), D4 (single agent),
D11 (provider topology — Gemini full loop / Workers AI cheap path), D18 (TanStack AI surface
deferred to M3), [docs/architecture.md](../../architecture.md)

## Context & scope

The cheap path is fully built. `retrieve()` in
[src/retrieval/retrieve](../../../src/retrieval/retrieve) returns `FusedHit[]` (hybrid
dense+sparse → RRF → rerank); `generateAnswer()` in
[src/retrieval/generate](../../../src/retrieval/generate) consumes that array and produces a
`GroundedAnswer` (cited answer or refusal, behind a three-layer refuse guard). This slice
adds the **last piece of retrieval Layer 1**: the **query-complexity gate** that routes
between the cheap path and a **full agentic loop**, and the **loop** itself (rewrite /
decompose → retrieve again → self-check sufficiency → re-retrieve → generate).

This closes the D3 shape that was locked up front specifically so it would not be retrofitted
onto a naive core. The loop is purely **additive** — it composes the existing `retrieve()`
and `generateAnswer()` without modifying either.

### Locked decisions (from the brainstorming session)

1. **Loop substrate: orchestrated loop, not a tool-calling agent.** Deterministic control
   flow in code; the "agentic" decisions (query rewrite/decompose, sufficiency self-check)
   are LLM-powered **sub-steps** behind the existing fake/real adapter pattern. Rationale: D18
   defers the TanStack AI + Gemini agent surface to M3; building a true tool-calling agent now
   would pull M3 dependencies forward and forfeit offline-deterministic testing. Swapping to a
   Gemini tool-calling substrate later is a substrate change, not a logic rewrite — the loop's
   steps stay the same.
2. **Router: heuristic rules, not a trained TF-IDF/SVM.** D3 names TF-IDF+SVM but hedges it
   ("e.g.", "deliberately not over-built"). A trained classifier needs labeled query examples
   that don't exist yet (the golden set is an M3 / error-analysis-first deliverable), so
   training one now would invent labels up front — against the project's own discipline. A
   pure heuristic function needs zero training data and is trivially testable; the interface is
   identical, so a classifier drops in later once real query traces exist.
3. **Routing is pre-retrieval only (v1).** The gate classifies the query string before any
   retrieval. D3's "sufficiency-uncertain" cases that look simple are caught by the cheap
   path's existing refuse guard; **no** cheap→complex escalation-on-low-confidence in this
   slice (it would need a relevance-floor tuning value deferred to D5). A clearly-marked
   extension point is left for it.
4. **`answer:query` becomes gate-aware** rather than adding a separate command — the gate
   routing automatically is the whole point of the slice and the demo's cost story.

## Module layout

A new `src/retrieval/loop/` unit, sibling to `embedder/ store/ reranker/ retrieve/ generate/`:

```
src/retrieval/loop/
  router.ts          # classifyComplexity() — pure heuristic gate, no deps
  reasoner/
    types.ts         # LoopReasoner interface, LoopPlan, SufficiencyVerdict
    fake.ts          # FakeLoopReasoner — deterministic, mode-configurable
    workers-ai.ts    # WorkersAiLoopReasoner — two JSON-constrained prompts + parse fns
  orchestrate.ts     # answerQuestion() — routes, runs the loop, composes retrieve+generate
  params.ts          # LoopParams (maxIterations, accumulation caps) + DEFAULT_LOOP_PARAMS
  types.ts           # RouteDecision, Complexity, AgenticDeps, AgenticResult
  *.test.ts          # alongside source, per project convention
  index.ts           # barrel
src/retrieval/answer-query.ts   # MODIFIED: route through answerQuestion(), print path
```

- `providers.ts` gains `selectLoopReasoner()` — `LOOP_REASONER=fake` → `FakeLoopReasoner`,
  else `WorkersAiLoopReasoner` from `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` (mirrors
  the existing `selectEmbedder` / `selectReranker` / `selectGenerator`).
- The `#/retrieval` barrel ([src/retrieval/index.ts](../../../src/retrieval/index.ts))
  re-exports the new public surface.
- No change to existing files beyond the barrel, `providers.ts`, and `answer-query.ts`.

The unit lives under `src/retrieval/` because the agentic loop **is** retrieval Layer 1 in
[architecture.md](../../architecture.md) — the "AGENTIC RETRIEVAL LOOP" box _wraps_ hybrid
retrieve → rerank → generate → refuse. The future `src/agent/` is a different concern: the
M2/M3 copilot / MCP / tool-calling-agent surface. This is retrieval orchestration, not the
copilot agent, so it stays in `src/retrieval/`.

## The router (`router.ts`)

```ts
type Complexity = 'cheap' | 'complex'
type RouteDecision = { complexity: Complexity; signals: string[] }
function classifyComplexity(query: string): RouteDecision
```

A **pure function** — no deps, no I/O — scoring complexity from features of the query string.
Any trigger flips the verdict to `complex`; a query that matches nothing is `cheap`. Candidate
signals (exact set + thresholds finalized at build, but the shape is fixed):

- **Multiple section/citation tokens** — ≥2 references like `§2695.7`, `790.03(h)`,
  `2695.5(e)(1)` (cross-section questions span clauses).
- **Coordinating conjunctions joining clauses** — `and` / `or` / `both … and` linking
  distinct asks.
- **Cross-reference phrases** — `as defined in`, `pursuant to`, `subject to`, `referenced in`
  (the query is asking us to follow a reference — the loop's job per D13).
- **Comparison / conflict words** — `compare`, `conflict`, `versus`, `differ`, `consistent
with`, `contradict`.
- **Multiple distinct entities / clause count** — heuristic clause segmentation over a small
  threshold.

`RouteDecision.signals` returns **which** signals fired, not just the verdict. This is
load-bearing: it is the demo's cost-gate story ("this query took the cheap path because it
matched no complexity signals"), the future OTel router-span attribute (Layer 4 / M3), and
what makes routing debuggable and unit-assertable.

The heuristic is deliberately not over-built (D3): legal/regulatory queries route well, and a
trained classifier can replace `classifyComplexity` behind the identical signature once real
traces exist.

## The loop reasoner seam (`reasoner/`)

The reasoner is the **only non-deterministic part of the slice** — the swappable LLM "brain"
of the loop, mirroring how `Generator` is the swappable LLM adapter for generation. One
interface, two methods (D3's two verbs: "rewrites the query" + "self-checks sufficiency"):

```ts
type LoopPlan = { queries: string[] } // 1..N retrieval queries (rewrite or decompose)
type SufficiencyVerdict = { sufficient: boolean; followups: string[] }

interface LoopReasoner {
  readonly id: string
  // Cold start: rewrite a vague query, or decompose a multi-clause query into sub-queries.
  plan(query: string): Promise<LoopPlan>
  // Warm: given what we've retrieved, is it enough? If not, what should we retrieve next?
  assess(query: string, passages: CitedPassage[]): Promise<SufficiencyVerdict>
}
```

- **`FakeLoopReasoner`** — deterministic and mode-configurable so tests drive every loop
  branch without a network: `alwaysSufficient` (assess returns sufficient immediately),
  `needsFollowup` (assess returns insufficient + a deterministic follow-up once, then
  sufficient), `decompose` (plan splits on a conjunction into multiple queries). No network.
- **`WorkersAiLoopReasoner`** — two REST calls (one per method) to a Workers AI instruct
  model, each requesting strict JSON validated with a Zod schema, one bounded repair retry on
  malformed JSON, **throws** on hard failure (non-2xx, still-unparseable after retry). Mirrors
  `WorkersAiGenerator`'s error discipline. Exact model id stays configurable (D11 tuning);
  structured-output mechanism confirmed against current Workers AI docs via `find-docs` at
  build time.

`CitedPassage` is the existing type from `generate/types.ts` — reused so `assess` sees exactly
what the generator will see.

## The orchestrator (`orchestrate.ts`)

The orchestrator is a **pure composition unit**: it depends on injected `retrieve`/`generate`
**callables**, not on a Postgres pool. This is the key isolation move — the loop's logic
(routing, accumulation, iteration, termination) becomes fully unit-testable offline with fakes
and **zero DB**, while the real DB path is already covered at the `retrieve()` level.

```ts
type AgenticDeps = {
  retrieve: (query: string) => Promise<FusedHit[]>
  generate: (query: string, hits: FusedHit[]) => Promise<GroundedAnswer>
  reasoner: LoopReasoner
}
type AgenticResult = {
  answer: GroundedAnswer
  route: RouteDecision
  iterations: number // retrieve rounds run (cheap path = 1)
}
function answerQuestion(
  query: string,
  deps: AgenticDeps,
  params?: Partial<LoopParams>,
): Promise<AgenticResult>
```

**Algorithm:**

1. `route = classifyComplexity(query)`.
2. **Cheap path** (`route.complexity === 'cheap'`): one `retrieve(query)` → `generate(query,
hits)`. Return `{ answer, route, iterations: 1 }`. Behaviorally identical to today's
   `answer:query`.
3. **Complex path** (the loop):
   1. `plan = await reasoner.plan(query)` → 1..N queries (rewrite or decompose).
   2. Retrieve each planned query; **accumulate** passages into a map **deduped by `chunkId`**,
      keeping the best `rerankScore` per chunk.
   3. `verdict = await reasoner.assess(query, accumulated)`.
   4. If `verdict.sufficient` **or** no iterations remain **or** the last round added no new
      chunks → break.
   5. Otherwise retrieve `verdict.followups`, accumulate, increment the iteration counter, go
      to (iii). Follow-up queries naturally resolve cross-references ("need §2695.2, which is
      referenced in the retrieved §2695.7 text" — D13: resolving cross-references is the loop's
      job).
   6. `generate(query, accumulatedTopN)` over the union of accumulated hits (sorted by best
      `rerankScore`, capped at `contextCap`). The **existing three-layer refuse guard fires
      unchanged** — if nothing verifies across all rounds, the result is a refusal.

**Termination is bounded three ways** so the loop can't run away: `verdict.sufficient`,
`maxIterations` (default **3** — within D3's "3–10× cost" envelope, conservative), and a
**no-progress** guard (a round that adds zero new chunks ends the loop).

```ts
type LoopParams = {
  maxIterations: number // default 3 — hard cap on retrieve rounds in the complex path
  contextCap: number // max accumulated hits handed to generate() (default ~8, ≈ contextTopN)
}
```

## CLI & offline path

[src/retrieval/answer-query.ts](../../../src/retrieval/answer-query.ts) is rewired to call
`answerQuestion()` instead of `retrieve()` + `generateAnswer()` directly. It binds the
injected callables — `retrieve: (q) => retrieve(pool, { embedder, reranker }, q)` and
`generate: (q, hits) => generateAnswer(q, hits, { generator })` — selects the reasoner via
`selectLoopReasoner()`, and prints:

- a **route line** — `path=cheap` or `path=complex (signals: conjunction, cross-reference)`
  plus `iterations=N`;
- then the cited answer (composed prose + numbered citation list) or `REFUSED [reason]:
detail`, exactly as today.

Cheap queries render identically to the current behavior; complex queries transparently run
the loop. Fully offline with `EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake`,
preserving the project's offline-CI invariant.

## Error handling — consistent with the generation slice

Same principle as `generate/`: **a refusal and an operational failure are different and must
never be conflated.** The reasoner's `WorkersAiLoopReasoner` **throws** on hard failures
(non-2xx, unparseable JSON after one repair) — it never degrades a broken plan/assess call
into a refusal or a silent empty plan. The only refusals the system emits are the three the
existing refuse guard produces inside `generateAnswer()`. A reasoner that throws aborts the
query loudly rather than poisoning M3's refusal eval set with operational failures.

One deliberate softening: if `reasoner.plan` returns an **empty** query list (a valid-JSON but
degenerate plan), the orchestrator falls back to retrieving the **original query** rather than
throwing — an empty plan is a reasoning quality issue, not an operational failure, and the
original query is always a safe retrieval input.

## Test matrix (all deterministic — no network, no LLM, no DB)

- **`router.test.ts`** — pure table-driven: representative single-clause queries → `cheap`
  with empty `signals`; multi-section / conjunction / cross-reference / comparison queries →
  `complex` with the expected `signals` listed. No deps.
- **`reasoner/fake.test.ts`** — `FakeLoopReasoner` modes produce the documented plan/assess
  outputs.
- **`reasoner/workers-ai.test.ts`** — mocked `fetch` (mirrors `generate/workers-ai.test.ts`):
  parses well-formed plan/assess JSON; repair retry on malformed-then-valid; throws after
  persistent malformed; throws on non-2xx.
- **`orchestrate.test.ts`** — the heart, with fake `retrieve`/`generate`/`reasoner` callables
  (no DB):
  - cheap route → single `retrieve` + `generate`, `iterations === 1`;
  - complex route → `plan` decomposes, passages accumulate, **dedupe by `chunkId`** keeps best
    score;
  - termination on `sufficient`, on `maxIterations`, and on **no-progress** (a round adding no
    new chunks);
  - empty-plan fallback retrieves the original query;
  - refuse guard still fires (fake generate returns a refusal → `answerQuestion` surfaces it
    with the correct `route`/`iterations`).
- **One slim end-to-end test** (Testcontainers pgvector + all fakes): a complex query runs
  `index → answerQuestion` through the real `retrieve()` over the store and the fake reasoner,
  returning an `answered` result — proves the seam end to end, offline-green.

## Deliberately out of scope

- **True tool-calling agent / TanStack AI / Gemini substrate** — M3 (D18). This slice's loop
  is the same logic on the orchestrated substrate; swapping is additive.
- **Trained TF-IDF/SVM router** — needs labeled traces (M3 / error-analysis-first); heuristic
  ships now behind the identical interface.
- **Cheap→complex escalation on low retrieval confidence** — needs the D5-tuned relevance
  floor; left as a marked extension point.
- **Any UI** — M2 answer cards / M3 TanStack AI streaming.
- **Token-usage / OTel spans** — observability is its own layer (D7/Layer 4), largely provided
  by TanStack AI's `otelMiddleware` in M3. `RouteDecision.signals` + `AgenticResult.iterations`
  make the data _ready_ to emit; wiring OpenTelemetry is not in this slice.
- **Calibrated `maxIterations` / router thresholds / reasoner prompt wording** — D5
  error-analysis tuning; ship the mechanism with placeholder defaults.

## Open implementation-time questions (resolved during writing-plans / build)

- Exact Workers AI text model id + structured-output mechanism for the reasoner — confirm via
  `find-docs` (reuse whatever `WorkersAiGenerator` settled on).
- Final router signal set + thresholds — chosen from the CA corpus's actual question shapes at
  build time, documented inline as placeholder-tunable.
- Whether the Zod schemas for `LoopPlan` / `SufficiencyVerdict` live in `reasoner/types.ts` or
  shared with `#/shared` (lean: keep local to the loop unit; they're producer-side contracts,
  same call as the generation slice made).

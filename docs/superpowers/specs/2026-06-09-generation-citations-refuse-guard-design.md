# Generate with section-level citations + refuse-if-unsupported guard — design

**Status:** design approved, pre-implementation
**Date:** 2026-06-09
**Roadmap slice:** M1 → "Generate with section-level citations + refuse-if-unsupported guard"
([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D3 (complexity gate / cheap path), D11 (provider topology),
D14 (citation-span checking), [docs/evals.md](../../evals.md),
[docs/architecture.md](../../architecture.md)

## Context & scope

The retrieval pipeline up to ranked hits already exists: `retrieve()` in
[src/retrieval/retrieve](../../../src/retrieval/retrieve) returns `FusedHit[]`, each hit
carrying a formatted section-level `citation`, the raw `body`, a `rerankScore`, and
`source` provenance. This slice adds the **generation layer** that consumes that array and
produces a cited answer — or a refusal.

This is the **cheap path only**. Per D3/D11, the query-complexity gate splits generation:
single-clause lookups answer via co-located Workers AI (`env.AI`, zero egress); the full
Gemini agentic loop is the **next** roadmap line. So this slice is strictly: _given these
ranked hits, generate a grounded, cited answer or refuse_ — **no query rewriting, no loop,
no complexity gate, no UI** (the M2 answer cards and M3 TanStack AI streaming surface come
later).

### Locked decisions (from the brainstorming session)

1. **Answer→citation contract: per-claim + supporting quote.** The generator emits claims,
   each with a citation _and_ a verbatim supporting quote, so M3's citation-span check
   (D14) is mechanical and the refuse guard has concrete teeth. Chosen over lighter
   "inline markers" / "prose + source-set" contracts to avoid a retrofit (D3: retrofit =
   rewrite).
2. **Refuse guard is three layers** (pre-gate → model-instructed → post-verification).
3. **Partial-failure policy: drop-and-keep with a refuse floor.** Unverified claims are
   dropped; refuse only if nothing survives. The answer prose _is_ the kept claims, so it
   can never reference a dropped claim.
4. **Generation architecture: Approach A** — one structured-generation LLM call, then
   fully deterministic verify / drop-and-keep / compose. Quote-snapping gives a verbatim
   guarantee without asking a small model for fragile character offsets.

## Module layout

A new `src/retrieval/generate/` unit, sibling to `embedder/ store/ reranker/ retrieve/`:

```
src/retrieval/generate/
  types.ts          # GenerationContext, RawGeneration, Generator,
                    # GroundedAnswer, GroundedClaim, RefusalReason, GenerateParams
  fake.ts           # FakeGenerator — deterministic, configurable (happy / refuse / bad-quote)
  workers-ai.ts     # WorkersAiGenerator — REST call + Zod parse + one repair retry
  generate.ts       # generateAnswer() orchestrator
  verify.ts         # quote-locate/snap + citation-from-provenance (deterministic teeth)
  *.test.ts         # alongside source, per project convention
src/retrieval/answer-query.ts   # CLI: pnpm run answer:query "<q>"
```

- `providers.ts` gains `selectGenerator()` — `GENERATOR=fake` → `FakeGenerator`, else
  `WorkersAiGenerator` from `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` (mirrors the
  existing `selectEmbedder` / `selectReranker`).
- The `#/retrieval` barrel ([src/retrieval/index.ts](../../../src/retrieval/index.ts))
  re-exports the new public surface.
- No change to existing files beyond the barrel and `providers.ts` (plus the `package.json`
  `answer:query` script).

The unit lives under `src/retrieval/` because generation is part of retrieval Layer 1 in
[architecture.md](../../architecture.md) (the "generate w/ citations → refuse" box sits
inside the retrieval loop). The agentic loop (next slice) may introduce `src/agent/`; that
is that slice's call, not this one's.

## Data contract

```ts
// Input the orchestrator hands the model — a closed-vocabulary passage list.
type GenerationContext = {
  query: string
  passages: {
    chunkId: string
    citation: string
    heading: string | null
    text: string
  }[]
}

// Raw, UNVERIFIED model output — claims exactly as the model asserts them.
type RawGeneration =
  | {
      refused: false
      claims: { text: string; citation: string; quote: string }[]
    }
  | { refused: true; reason: string }

// Final product, after the deterministic guard.
type GroundedClaim = {
  text: string // a standalone, grounded sentence
  citation: string // section-level (e.g. "10 CCR § 2695.5(e)(1)") — DERIVED FROM PROVENANCE
  quote: string // verbatim span of the source chunk's body (snapped to exact)
  chunkId: string // provenance link to the exact FusedHit
}

type RefusalReason =
  | 'no_retrieval' // pre-gate: zero hits
  | 'below_relevance_floor' // pre-gate: best rerankScore under the floor
  | 'model_refused' // the model declined
  | 'no_verified_claims' // every claim failed verification

type GroundedAnswer =
  | { kind: 'answered'; answer: string; claims: GroundedClaim[] }
  | { kind: 'refused'; reason: RefusalReason; detail?: string }

type GenerateParams = {
  relevanceFloor: number // min top rerankScore to attempt generation — PLACEHOLDER, D5-tunable
  contextTopN: number // how many ranked hits to pass as passages (default ~8 = all reranked)
  minQuoteChars: number // min normalized quote length to count as support
}
```

### Two load-bearing properties

- **The answer prose _is_ the kept claims.** Each claim's `text` is a standalone sentence;
  `answer` is the kept claims joined. No separate prose field that could reference a dropped
  claim — this is what makes drop-and-keep consistent, and it hands M3 a clean
  per-sentence→citation mapping for faithfulness scoring.
- **The quote is the source of truth; the citation is derived from where the quote lives.**
  The model emits a `citation` for discipline and as a cross-check signal, but verification
  does not trust it as authoritative: it locates the `quote` inside the passages, then sets
  the claim's `citation`/`chunkId` from whichever passage actually contains it. A model that
  quotes §2695.7 but mislabels it §2695.5 is corrected, not dropped. Citation accuracy
  becomes a property of provenance rather than model honesty.

`RefusalReason` is a discriminated enum so the M3 adversarial no-answer set can score
refusals by _why_ — separating "retrieval found nothing" from "model declined."

## The Generator seam

```ts
interface Generator {
  readonly id: string
  generate(ctx: GenerationContext): Promise<RawGeneration>
}
```

The `Generator` is the only non-deterministic part of the slice — the swappable LLM adapter
(fake / Workers AI / Gemini-later). It returns raw, unverified output. Everything that
decides what the user sees (verification, drop-and-keep, compose) is deterministic code in
`generate.ts` / `verify.ts`. This mirrors how `retrieve()` orchestrates the
`embedder`+`reranker` adapters while owning fusion itself.

- **`FakeGenerator`** — deterministic and configurable so tests can drive each branch:
  happy path (echoes a substring of the top passage as a verifiable claim), model-refusal,
  and bad-quote (a claim whose quote is absent from every passage). No network.
- **`WorkersAiGenerator`** — REST call to a Workers AI instruct model (mirrors
  `reranker/workers-ai.ts`), requests strict JSON, validates with a Zod schema, one bounded
  repair retry on malformed JSON. The exact model id stays unlocked/configurable (D11
  tuning); the structured-output mechanism (`response_format: json_schema` vs
  prompt-instructed JSON) is confirmed against current Workers AI docs at implementation
  time via `find-docs`.

## The `generateAnswer()` orchestrator & three-layer guard

```ts
function generateAnswer(
  hits: FusedHit[],
  deps: { generator: Generator },
  params?: Partial<GenerateParams>,
): Promise<GroundedAnswer>
```

1. **Layer 1 — pre-generation gate (no LLM spend).**
   - `hits.length === 0` → `refused('no_retrieval')`.
   - `max(hit.rerankScore) < params.relevanceFloor` → `refused('below_relevance_floor')`.
   - `relevanceFloor` ships with a placeholder default, explicitly D5-tunable (same pattern
     as the provisional `vector(1024)` in `002_embeddings.sql`).
2. Build `GenerationContext` from the top-`contextTopN` hits, passing each chunk's exact
   `citation` as the closed vocabulary the model must cite from.
3. `raw = await generator.generate(ctx)`.
4. **Layer 2 — model-instructed refusal.** `raw.refused === true` →
   `refused('model_refused', raw.reason)`.
5. **Layer 3 — per-claim verification** (`verify.ts`, deterministic): drop unverifiable
   claims, snap quotes, derive citation/chunkId from provenance.
6. `kept.length === 0` → `refused('no_verified_claims')`. Otherwise →
   `answered(compose(kept), kept)`.

## The verify algorithm (`verify.ts`)

For each raw claim, the quote is the anchor:

1. **Normalize** the claim's `quote` and each passage `body` for matching only — collapse
   whitespace runs, normalize quotes/dashes, lowercase. (Models lightly reformat; raw
   `===` would reject good quotes.)
2. **Locate** the normalized quote as a substring of each passage's normalized body. Map
   the normalized hit span back to the **exact** original substring of that `body`; that
   exact substring becomes the stored `quote` (verbatim-by-construction).
3. **Resolve provenance:** the passage where the quote was found supplies the authoritative
   `citation` and `chunkId`.
   - Found in **none** → drop (hallucinated quote).
   - Found in **exactly one** → keep.
   - Found in **multiple** (duplicate text across sections, rare) → tie-break: prefer the
     passage whose `citation` matches the model's asserted citation; else highest
     `rerankScore`.
4. **Minimum quote length** (`minQuoteChars`, after normalization) so a model can't
   "verify" a claim by quoting the word _"the"_.

Payoff: M3's citation-span check collapses to `chunk.body.includes(claim.quote)` — true by
construction here, so the eval checks the _claim_, not our formatting.

## CLI & offline path

`src/retrieval/answer-query.ts` → `pnpm run answer:query "<question>"`: wires
`selectEmbedder` / `selectReranker` / `selectGenerator`, runs `retrieve()` then
`generateAnswer()`, and prints either the composed answer with a numbered citation list
(each line: citation + verbatim quote) or `REFUSED [reason]: detail`. Fully offline with
`EMBEDDER=fake RERANKER=fake GENERATOR=fake`, preserving the project's offline-CI invariant.

## Error handling — a principle, not just plumbing

**A refusal and an operational failure are different and must never be conflated.** A
refusal means _retrieval doesn't support an answer_ — one of the four `RefusalReason`s. A
network 5xx from Workers AI, or JSON still unparseable after one repair retry, is an
**operational failure** → it throws (loud), as `WorkersAiReranker` already does. Turning a
broken model call into a refusal would silently poison the M3 refusal eval set with failures
unrelated to support. So: `WorkersAiGenerator` throws on hard failures; only the three guard
layers produce refusals.

## Test matrix (all deterministic — no network, no LLM)

- **`verify.test.ts`** — exact match; whitespace/case/dash-normalized match; quote-not-found
  → drop; citation derived from the found passage (model's wrong label corrected);
  duplicate-quote tie-break; min-length guard.
- **`generate.test.ts`** — orchestrator over in-memory `FusedHit[]` + `FakeGenerator`: happy
  path; `no_retrieval` (empty); `below_relevance_floor` (low scores); `model_refused`
  passthrough; **drop-and-keep** (mixed good/bad claims → only good survive);
  `no_verified_claims` (all dropped).
- **`workers-ai.test.ts`** — mocked `fetch` (mirrors `reranker/workers-ai.test.ts`): parses
  well-formed JSON; repair retry on malformed-then-valid; throws after persistent malformed;
  throws on non-2xx.
- **One slim end-to-end test** (Testcontainers pgvector + all fakes): `index → retrieve →
generateAnswer` returns an `answered` result — proves the seam end to end, offline-green.

## Deliberately out of scope

- **Agentic loop, query rewriting, complexity gate** — the next roadmap slice.
- **Any UI** — M2 answer cards / M3 TanStack AI streaming.
- **Gemini full-loop generation** — cheap-path Workers AI only here (D11).
- **Token-usage / OTel spans** — observability is its own layer (D7), largely provided by
  TanStack AI's `otelMiddleware` in M3; threading usage now is premature scope.
- **The calibrated `relevanceFloor` / prompt wording** — D5 error-analysis tuning; ship the
  mechanism with placeholder defaults.

## Open implementation-time questions (resolved during writing-plans / build)

- Exact Workers AI text model id + structured-output mechanism — confirm via `find-docs`.
- Whether the Zod schema for `RawGeneration` lives in `generate/types.ts` or is shared with
  `#/shared` (lean: keep it local to the generation unit; it's a producer-side contract).

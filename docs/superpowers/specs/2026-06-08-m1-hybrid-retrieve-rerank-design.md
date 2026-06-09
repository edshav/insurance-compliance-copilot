# Design — M1 hybrid retrieve + rerank: two indexes → one ranked, cited candidate list

**Status:** approved (brainstorming) — pending implementation plan
**Date:** 2026-06-08
**Milestone:** M1 (Retrieval backend), fourth slice (follows corpus-staging + chunking + embed-index)
**Related decisions:** D3 (the full hybrid shape locked up front: hybrid retrieve _fused via RRF_ → rerank, all eventually behind the agentic gate — never naive `chunk → embed → top-k`), D4 (single tool-calling agent — this slice is the agent's future `retrieve` tool, not an agent), D5 (the k-values / RRF constant / rerank depth are tuning numbers set from error-analysis, not guessed up front), D8 (one package + domain folders + the public-surface import-boundary rule), D11 (reranker resolved-in-principle to co-located Workers AI `@cf/baai/bge-reranker-base`, _earned by the D5 check_; store stays the single unified dense+sparse Postgres so RRF is one fusion, not a cross-store join), D13 (the contextual prefix the embedder/FTS saw is the same self-locating text the reranker should score).

## Where this sits

The embed-index slice (PR #11, merged) stood up the **searchable store**: `src/retrieval/store` owns all Postgres, exposing three domain-typed primitives — `upsertChunks`, `denseSearch(queryVec, k, embedder)`, `sparseSearch(query, k)` — over the committed **227-chunk** CA corpus (Cal. Ins. Code §790.03 + 10 CCR §2695). That slice deliberately stopped at **two independent read primitives**: it proved each index returns sane top-k, but never fused them, never reranked, never produced a single answerable candidate list.

This slice is that composition. It turns "two lists, separately sane" into **one ranked, deduplicated, reranked candidate list with citation + provenance** — the `retrieve()` a caller (and, two slices later, the agent's `retrieve` tool) invokes. It is the **cheap path** of the D3 gate: _one hybrid retrieve + rerank, no loop, no query rewrite._

The store was already shaped for this: `SearchHit.rank` exists ("the next slice's RRF fuses on it") and `denseSearch` takes a query **vector**, never importing an embedder — so "embed → fuse → rerank" composes cleanly _above_ the store boundary.

## Goal

Produce the **single hybrid `retrieve()`** and its runnable surface. Concretely:

1. A pure **RRF fusion** of the dense + sparse `SearchHit[]` lists into one ranked candidate list, fusing on rank (not raw score) and carrying arm-provenance.
2. A **`Reranker` interface** with two implementations — `FakeReranker` (deterministic, credential-free CI) and `WorkersAiReranker` (`@cf/baai/bge-reranker-base` via REST) — mirroring the embed-index slice's `Embedder` pattern.
3. A **`retrieve()` composition**: embed query → dense + sparse (concurrent) → RRF fuse → rerank top candidates → return the final `FusedHit[]`.
4. A **`retrieve:query` CLI** — the slice's runnable surface + manual-sanity hook, mirroring `index:corpus`.

It does **not** route by query complexity, rewrite/decompose queries, loop, generate prose answers, or refuse — those are the next two M1 slices. This slice's value is the **one composable retrieval call** the rest of M1 builds on.

## The central tension, and how we resolve it

Two scores that **cannot be compared**. Dense `denseSearch` returns cosine similarity (`1 - distance`, bounded ~0–1); sparse `sparseSearch` returns Postgres `ts_rank` (unbounded, corpus-relative). Min-max normalizing them is a guess that varies per query. **RRF sidesteps the problem entirely: it discards the scores and fuses on _rank_** — `score(chunk) = Σ_arms 1/(rrfK + rank_in_arm)`. A chunk that is both semantically close (dense) **and** an exact §-token match (sparse) earns two moderate contributions that sum above either single strong signal. That cross-arm agreement is precisely the hybrid-beats-either-arm effect D3 banks on for statute text, where exact `§2695.7` / `§790.03(h)(3)` token matching is load-bearing and pure vector search blurs it.

The numbers stay deferred. Per D5, `rrfK`, the per-arm candidate depths, the rerank input depth, and the final `k` are **tuning values set from error-analysis on the CA corpus, not borrowed from a non-legal benchmark.** We ship defensible placeholders in **one named, commented site** (`retrieve/params.ts`, `DEFER:D5`) — the same honest move as the embed-index slice flagging `vector(1024)` provisional. Changing them later is editing one file, not reshaping the pipeline.

The reranker is real, but not locked. D11 resolves the reranker to Workers AI `@cf/baai/bge-reranker-base` _in principle_, "earned by the same D5 check vs Cohere/Voyage." Building `WorkersAiReranker` now no more locks that bake-off than building `WorkersAiEmbedder` locked the embedding bake-off — it is one candidate behind an interface, with the cred-free `FakeReranker` as CI's engine. The architecture's honest expectation stands: rerank is **a small incremental gain on top of contextual + hybrid, not the main lever** — so the seam matters more than the model.

## Scope boundary

**In scope:**

- `src/retrieval/reranker/` — `Reranker` interface + `FakeReranker` (deterministic) + `WorkersAiReranker` (REST) + a tolerant `parseRerank`, mirroring `embedder/`.
- `src/retrieval/retrieve/` — pure `reciprocalRankFusion()`, the `retrieve()` composition, and `params.ts` (the D5-deferred tunables).
- `src/retrieval/retrieve-query.ts` — the offline `retrieve:query` CLI (env-selected Fake/Workers AI embedder **and** reranker), mirroring `index-corpus.ts`.
- Public-surface additions to `#/retrieval` (`index.ts`) + one `package.json` script.
- Unit tests (RRF, FakeReranker, parseRerank) + a Testcontainers integration suite (real `pgvector`, FakeEmbedder + FakeReranker, cred-free).

**Out of scope (deferred, not dropped):** the agentic retrieval loop + query-complexity gate + query rewrite/decomposition (D3, next slice) · answer **generation** with citations + the refuse-if-unsupported guard (D3, the slice after) · the D5 rerank-model bake-off _decision_ and the k/rrfK tuning _values_ (the seam + placeholders are ready; the choices wait for M3 error-analysis) · scored retrieval quality / the DOI-exam golden set (M3) · Hyperdrive / in-Worker-runtime wiring (the embed-index slice's deferred Phase B; `retrieve()` runs against an injected `pg` Pool, exactly like the store's integration tests) · New York (D12 deferred second state).

## The `Reranker` interface

Mirrors `Embedder`: a tiny capability behind an `id`, two implementations, cred-free fake for CI.

```ts
/** One reranked input, by position in the documents array. */
type RerankResult = { index: number; score: number }

interface Reranker {
  /** Stable id for the reranker span / debug output (e.g. '@cf/baai/bge-reranker-base'). */
  readonly id: string
  /**
   * Score `documents` for relevance to `query`; return results sorted by
   * descending score. `topN` caps how many are returned (default: all).
   * `index` points back into the input `documents` array.
   */
  rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]>
}
```

- **`FakeReranker`** — deterministic query↔document token-overlap score (lowercased token-set overlap), sorted descending. It is the cred-free-CI analog of `FakeEmbedder`: identical inputs → identical order, **and it actually reorders** (overlap discriminates), so a test can assert "rerank changed the fused order," not just "rerank ran." Tests _mechanics_ (the seam, the index mapping, the reorder), not semantic quality.
- **`WorkersAiReranker`** — REST call to `@cf/baai/bge-reranker-base` (account id + API token from env, `fetch`, no SDK). `parseRerank` is tolerant of the documented response shape(s) — the same pattern as `parseEmbeddings` in the embed-index slice. The exact request/response wire format will be pinned via `find-docs` in the implementation plan; the interface above is the architecture, not the wire format.

The reranker scores the chunk's **self-locating text** — `contextPrefix + "\n" + body`, reconstructing the `embeddingInput` the embedder and FTS already saw (D13) — so the cross-encoder reads the citation header, not a bare clause.

## RRF fusion (pure, no DB knowledge)

```ts
/** Fuse ranked lists on rank. Pure: SearchHit[][] in, fused candidates out — zero DB knowledge. */
function reciprocalRankFusion(
  lists: SearchHit[][],
  rrfK: number,
): FusedCandidate[]
```

- For each chunk across all input lists, `rrfScore = Σ 1/(rrfK + rank_in_list)`; dedupe by `chunk.chunkId`; sort by `rrfScore` descending.
- Carries **arm provenance** — `arms: ('dense' | 'sparse')[]` — recording which input lists surfaced each chunk. Free to compute during the merge; it powers the CLI's "found via BM25 exact-match" line and feeds the later observability/eval spans (retriever metadata, D7).
- The store's `SearchHit` already gives this function everything it needs (`chunk`, `rank`). Keeping fusion a pure function over `SearchHit[]` lists — the isolation the embed-index slice set up "a slice early" — means it unit-tests with hand-built lists and no container.

Two types track the two pipeline stages, so neither carries a field its stage can't fill: `FusedCandidate` is RRF's output (no rerank score exists yet); `FusedHit` is `retrieve()`'s output (rerank has run, rank is final).

```ts
/** RRF output — pre-rerank. */
type FusedCandidate = {
  chunk: RetrievedChunk // the store's domain type, unchanged
  rank: number // 1-based rank in the fused (pre-rerank) order
  rrfScore: number // fused score
  arms: ('dense' | 'sparse')[] // which retrieval arms surfaced it
}

/** retrieve() output — post-rerank. */
type FusedHit = Omit<FusedCandidate, 'rank'> & {
  rank: number // FINAL 1-based rank, after rerank
  rerankScore: number // the reranker's score for this chunk
}
```

## The `retrieve()` composition

```ts
retrieve(
  pool: Pool,
  deps: { embedder: Embedder; reranker: Reranker },
  query: string,
  params?: Partial<RetrieveParams>,
): Promise<FusedHit[]>
```

Data flow:

```text
query (raw text)
  │
  ├─ embed(query, 'query') ──▶ denseSearch(pool, queryVec, denseK, embedder.id)  ┐
  │                                                                              ├─ Promise.all (concurrent)
  └─ sparseSearch(pool, query, sparseK)  (FTS tokenizes server-side, raw text) ──┘
                          │
                          ▼
        reciprocalRankFusion([dense, sparse], rrfK)  → FusedCandidate[] (by rrfScore)
                          │  take top rerankTopN, build docs = contextPrefix + "\n" + body
                          ▼
        reranker.rerank(query, docs, finalK)  → reorder, attach rerankScore
                          ▼
        FusedHit[]  (final rank 1..finalK, rerankScore, rrfScore, arms)
```

- **Concurrency:** the dense arm (embed-then-search) and the sparse arm run under one `Promise.all`. Embedding the query is the dense arm's first step; the sparse arm needs no embedding, so it overlaps the embed latency for free.
- **`retrieve()` is a thin composition** — like `index-corpus.ts`, it holds no SQL and no model internals; it wires the store primitives, the injected embedder/reranker, and the pure RRF together. Each underlying piece stays independently testable.
- **`embedder.id` flows to `denseSearch`** so the dense arm reads the matching `(chunk_id, embedder)` vectors — the versioning the embed-index slice built.

## Placeholder params (`retrieve/params.ts`, all `DEFER:D5`)

One named site, defensible defaults, explicitly provisional — the tuning surface error-analysis will set:

```ts
// DEFER:D5 — tuned from error-analysis on the CA corpus, not guessed. Placeholders.
type RetrieveParams = {
  denseK: number // candidates pulled from the dense arm
  sparseK: number // candidates pulled from the sparse arm
  rrfK: number // RRF rank-discount constant (conventional default 60)
  rerankTopN: number // fused candidates fed to the cross-encoder (cap — reranking all is wasteful)
  finalK: number // hits returned to the caller
}
const DEFAULT_PARAMS: RetrieveParams = {
  denseK: 20,
  sparseK: 20,
  rrfK: 60,
  rerankTopN: 20,
  finalK: 8,
}
```

## The `retrieve:query` CLI

`src/retrieval/retrieve-query.ts` → `pnpm run retrieve:query "does an insurer have to acknowledge a claim within 15 days?"`

- Env-selected embedder **and** reranker, the same switch `index:corpus` established: `EMBEDDER=fake RERANKER=fake` runs fully offline (deterministic, no creds); the real path uses `WorkersAiEmbedder` + `WorkersAiReranker` with `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`.
- `createPool` from `DATABASE_URL` (the store's existing Node connection source), `retrieve()`, then print each hit: final rank · citation · `arms` · `rrfScore` / `rerankScore` · a body snippet.
- The slice's runnable surface + the manual-sanity eyeball (real embedder + reranker over the real indexed corpus): for a §2695.7-timeline question, do the top hits name the right subsections? _Sane, not scored — scoring is M3._

> The CLI reads the **already-indexed** store, so it presumes `db:migrate` + `index:corpus` have run (the embed-index slice's entry points). For a real run the same embedder must have indexed the corpus, since `denseSearch` filters by `embedder.id`.

## Repo layout

```text
src/
  retrieval/
    embedder/                 # (existing — the query is embedded via this)
    store/                    # (existing — denseSearch / sparseSearch / SearchHit)
    reranker/                 # NEW — sibling capability to embedder/
      types.ts                #   Reranker interface + RerankResult
      fake.ts                 #   FakeReranker (deterministic token-overlap; CI)
      workers-ai.ts           #   WorkersAiReranker (@cf/baai/bge-reranker-base) + parseRerank
      fake.test.ts
      workers-ai.test.ts
    retrieve/                 # NEW — the hybrid composition
      rrf.ts                  #   reciprocalRankFusion() (pure) + FusedCandidate / FusedHit
      params.ts               #   RetrieveParams + DEFAULT_PARAMS (DEFER:D5)
      retrieve.ts             #   retrieve() composition
      rrf.test.ts
      retrieve.test.ts        #   integration (Testcontainers) + unit with fakes
    retrieve-query.ts         # NEW — the retrieve:query CLI (mirrors index-corpus.ts)
    index.ts                  # public surface (#/retrieval) — add reranker + retrieve exports
```

**Public surface additions** (`#/retrieval`): `Reranker`, `RerankResult`, `FakeReranker`, `WorkersAiReranker`, `parseRerank`, `reciprocalRankFusion`, `FusedCandidate`, `FusedHit`, `RetrieveParams`, `DEFAULT_PARAMS`, `retrieve`.

**New dependencies:** none — `fetch` for the REST reranker (as the embedder did), `pg` already present.

**New script:** `"retrieve:query": "tsx src/retrieval/retrieve-query.ts"`.

## Testing & the "done" bar

- **Unit (no DB):**
  - `reciprocalRankFusion` — known input ranks → known fused order; a chunk present in **one** arm only still fuses; ties; the `rrfK` constant's effect on ordering; `arms` provenance correct.
  - `FakeReranker` — determinism (identical inputs → identical order) and that it **reorders** a shuffled input by overlap; `topN` truncation; `index` maps back to inputs.
  - `parseRerank` — both documented Workers AI response shapes → `RerankResult[]` (the `parseEmbeddings` test pattern).
- **Integration (real Postgres + pgvector via Testcontainers, FakeEmbedder + FakeReranker, cred-free):** migrate → index a fixture (reuse the store's index path) → `retrieve()` end-to-end and assert:
  1. **Hybrid union** — a chunk findable only by the sparse arm (an exact §-token / rare-term match that dense ranks low) appears in the fused result, demonstrating hybrid > dense-only.
  2. **Fusion ordering** — a chunk surfaced by **both** arms outranks one surfaced by a single arm (cross-arm agreement wins).
  3. **Rerank applied** — the returned order reflects the reranker, not raw RRF (assert against a known FakeReranker reorder), and `len ≤ finalK`.
- **`pnpm check`** (typecheck + Oxlint with the D8 import-boundary rule + Oxfmt + Vitest) and **`pnpm run build`** green; `src/retrieval` exposes the new surface via `index.ts`; **no reranker/Postgres code leaks into the client bundle** (nothing under `src/routes` imports `#/retrieval`).
- **One manual developer sanity-eyeball:** `retrieve:query` with the real Workers AI embedder + reranker over the real indexed corpus returns plausible §2695.7 / §790.03(h) subsections for a sample question. _Sane, not scored — scoring is M3._

Built TDD, one commit per task (mirroring PR #11's cadence).

## Corpus currency & updates

`retrieve()` is a pure read over the indexed store + the injected embedder/reranker — it adds no new ingestion surface. A corpus refresh still flows through the existing chain (`parse:corpus` → `chunk:corpus` → `validate:*` → `db:migrate` → `index:corpus`); `retrieve:query` then reads whatever is indexed. Because the dense arm filters by `embedder.id`, querying with the embedder that indexed the corpus is the contract (already true of the store).

## Acceptance criteria

- `reciprocalRankFusion`, `FakeReranker`, and `parseRerank` unit suites green (no DB, no creds).
- The Testcontainers integration suite green: hybrid union, fusion ordering, and rerank-applied all hold with `FakeEmbedder` + `FakeReranker` — no cloud creds.
- `pnpm run retrieve:query "<question>"` runs end-to-end against the indexed store and prints ranked hits with citation · arms · scores; `EMBEDDER=fake RERANKER=fake` works fully offline.
- One manual real-embedder + real-reranker eyeball: top hits for a §2695.7-timeline question are plausible. _Sane, not scored._
- `pnpm check` and `pnpm run build` green; the new public surface is exported via `#/retrieval`; no retrieval/Postgres/reranker code in the client bundle.

## Out of scope (deferred, not dropped)

The agentic retrieval loop + query-complexity gate + query rewrite/decomposition (D3) · answer generation with section-level citations + the refuse-if-unsupported guard (D3) · the D5 rerank-model bake-off _decision_ and the k/rrfK/depth tuning _values_ · scored retrieval quality + the DOI-exam golden set (M3) · Hyperdrive / in-Worker-runtime wiring (the embed-index slice's Phase B) · OTel retriever/reranker spans (D7, M3) · New York (D12 deferred second state).

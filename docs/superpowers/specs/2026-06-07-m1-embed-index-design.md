# Design — M1 embed + index slice: chunks → searchable store (dense vectors + BM25/FTS)

**Status:** approved (brainstorming) — pending implementation plan
**Date:** 2026-06-07
**Milestone:** M1 (Retrieval backend), third slice (follows corpus-staging + chunking)
**Related decisions:** D3 (build the full hybrid pipeline shape, never naive `chunk → embed → top-k`; both dense + sparse in one store), D5 (the embedding model + tuning numbers come from error-analysis on the corpus, not guessed up front), D8 (one package + domain folders + the public-surface import-boundary rule), D10 (Cloudflare Workers + Hyperdrive → Postgres; the sparse/BM25 side lives in Postgres FTS, not an in-memory index), D11 (store = Postgres + pgvector — Vectorize rejected as dense-only; embeddings via co-located Workers AI; the embedding model is a D5 bake-off and re-embedding is "rewrite-class"), D13 (the contextual prefix is already baked into each chunk's `embeddingInput`).

## Where this sits

The chunking slice (merged in PR #6) produced the committed chunk artifact in `corpus/ca/chunks/*.json` + `manifest.json` — **227 chunks** across 15 sections (Cal. Ins. Code §790.03 and 10 CCR §2695.1–.14). Each chunk already carries the field this slice consumes:

- `embeddingInput` — the exact contextual-prefixed string to embed (`contextPrefix + "\n" + text`, the D13 contextual-chunking output), and
- `id`, `anchor` (citation path + canonical citation), `source` (provenance), `segments`, `charCount`.

That slice stopped **before** embedding and indexing on purpose. This document is the next slice: turn the committed chunks into a **searchable store** — a dense vector index (pgvector) and a sparse keyword index (Postgres FTS) — plus the offline job that fills it and the minimal lookups that prove it works.

## Goal

Stand up the **searchable library**, not the answering. Concretely:

1. A Postgres schema (pgvector + FTS) that holds the chunks in two complementary, queryable forms.
2. An offline `index:corpus` job that reads the chunk artifacts, embeds them, and upserts rows (dense vectors + the generated FTS column).
3. Two **read primitives** — a dense KNN lookup and a sparse FTS lookup — purely to prove each index returns sane results.

It does **not** fuse the two result lists, rerank, route by query complexity, generate answers, or refuse — those are later M1 slices. This slice's value is a populated, queryable store with the embedder held as a swappable, versioned attribute.

## The central tension, and how we resolve it

D11 says the embedding model is chosen by the **D5 error-analysis bake-off** on the insurance corpus — and that re-embedding is **"rewrite-class."** But error-analysis needs a working retrieval pipeline (M3) to analyze, and this slice (M1) needs to embed _something_ now. We can't resolve the bake-off here, so we refuse to bake the choice in:

- **Version the embedder in the schema.** Embeddings are keyed by `(chunk_id, embedder)`, so any number of embedders coexist and the eventual D5 comparison is a `SELECT`, not a re-index.
- **Populate exactly one reversible default now:** co-located **`@cf/baai/bge-m3`** (1024-dim, Workers AI). Per D11, co-location is the _tiebreaker, not the selector_ — this is a defensible placeholder, not the final answer.
- **Re-embedding becomes a parameterized re-run.** Adding a D5 candidate later = one new `Embedder` implementation + one INSERT pass. At 227 chunks it costs seconds; the discipline exists for when the corpus is 50 states.

> **pgvector caveat (load-bearing, verified against current pgvector docs):** a `vector(N)` column has a **fixed** dimension `N`, and an HNSW index **requires** that fixed dimension. So the `(chunk_id, embedder)` schema accommodates any number of **same-dimension** embedders for free; a **different-dimension** candidate (e.g. `embeddinggemma-300m` at 768, `gemini-embedding-001` at 1536) needs a sibling vector column/table — a small, anticipated migration, not a rewrite. Naming that limit is the honest version of "bake-off-ready."

## Scope boundary — and the two phases

This slice ships in two phases with a **hard seam**, so the reproducible core lands independently of any cloud dependency.

### Phase A — local, CI-gated (the reproducible core)

**In scope:**

- The `src/retrieval` domain folder + its public `index.ts` surface (obeys the existing D8 import-boundary rule — it imports `#/shared` for the chunk schema, never another domain's internals).
- SQL schema + a minimal forward-only migration runner (`chunks`, `embeddings`, their indexes). No ORM — it is two tables.
- An `Embedder` interface with two implementations: `FakeEmbedder` (deterministic, used in CI — no creds) and `WorkersAiEmbedder` (`@cf/baai/bge-m3` via the Workers AI REST API — real vectors).
- `index:corpus` — an offline CLI (the `chunk:corpus` pattern) that validates the chunk artifacts, embeds each `embeddingInput`, and upserts `chunks` + `embeddings` rows idempotently.
- Two read primitives: `denseSearch(q, k)` (KNN over pgvector) and `sparseSearch(q, k)` (Postgres FTS). Raw top-k only.
- Integration tests against an **ephemeral Postgres + pgvector** via Testcontainers, plus unit tests. This is the slice's CI "done bar" and runs cred-free (FakeEmbedder).

**Out of Phase A:** any live cloud dependency. Real cloud embedding still needs a Cloudflare token (used by a developer locally and in Phase B), but the _pipeline correctness_ is proven in CI with the fake.

### Phase B — prove it on the real store (separable cap, needs your creds)

**In scope:** enable pgvector on Supabase → apply migrations → run `index:corpus` once against Supabase with the real `bge-m3` → a tiny Worker route runs `denseSearch` over **Hyperdrive** from the Worker runtime, proving the `pg` + `nodejs_compat` + Hyperdrive path (D10) _and_ the in-Worker `env.AI` query-embedding the next slice relies on.

**Why separable:** if the Supabase/Cloudflare accounts aren't ready when Phase A merges, Phase B splits into its own micro-slice with nothing lost. Phase B needs a Supabase project + connection string, a Cloudflare account/API token + Hyperdrive config, and Workers Paid (~$5/mo, per D10). The repo can't provision the user's cloud — Phase B is the wiring + a one-shot verification on top of accounts the user owns.

**Out of scope (deferred, not dropped):** RRF fusion of the dense + sparse lists · reranking (Workers AI `bge-reranker-base`, T3/D11) · the agentic retrieval loop + query-complexity gate (D3) · answer generation + the refuse-if-unsupported guard · the D5 embedding bake-off _decision_ (the schema is ready for it; the choice waits for M3 error-analysis) · scored retrieval quality (golden set, M3) · New York (the D12 deferred second state).

## Data model

Two tables. Chunk **facts** are separated from per-embedder **vectors** — that separation is exactly what makes the embedder versioned and swappable.

```sql
-- chunk facts: one row per chunk, embedder-independent
chunks (
  chunk_id        text primary key,        -- 'inscode-790.03-a'
  corpus          text        not null,    -- 'ca'
  instrument      text        not null,    -- 'Ins. Code' | '10 CCR'
  section         text        not null,    -- '790.03'
  subsection_path text[]      not null,    -- {'a'}
  citation        text        not null,    -- 'Cal. Ins. Code § 790.03(a)'
  heading         text,                     -- nullable (some sections have none)
  context_prefix  text        not null,
  body            text        not null,    -- chunk.text (verbatim, citable)
  embedding_input text        not null,    -- exact text we embed
  char_count      int         not null,
  source          jsonb       not null,    -- provenance (url, retrievedDate, instrument, sourceDocVersion)
  fts             tsvector generated always as
                    (to_tsvector('english', embedding_input)) stored
)
-- GIN index on fts                      ← the sparse / BM25 side (D10/D11)

-- per-embedder vectors: one row per (chunk, embedder)
embeddings (
  chunk_id   text         not null references chunks(chunk_id) on delete cascade,
  embedder   text         not null,        -- '@cf/baai/bge-m3'
  dim        int          not null,        -- 1024
  vec        vector(1024) not null,
  indexed_at timestamptz  not null,
  primary key (chunk_id, embedder)
)
-- HNSW index: USING hnsw (vec vector_cosine_ops)   ← the dense side (D11)
```

| Decision              | Choice                                                        | Why                                                                                                                                                                                                          |
| --------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Distance metric       | cosine — `vector_cosine_ops`, queried with the `<=>` operator | Standard for normalized text embeddings; `bge-m3` outputs work with cosine.                                                                                                                                  |
| Dense index           | HNSW                                                          | Better recall/latency than IVFFlat for a small, static corpus; no training step.                                                                                                                             |
| Sparse index          | `tsvector` generated column + GIN                             | D10 mandates the sparse side lives in Postgres FTS (Workers has no long-lived in-memory index). Generated + `STORED` keeps it in lockstep with `embedding_input`.                                            |
| What gets FTS-indexed | `embedding_input` (prefix + body)                             | Includes the self-locating citation prefix, so section tokens are keyword-matchable. (English tokenization of section numbers like `2695.7` is imperfect — flagged as a D5 tuning concern, not solved here.) |
| Embedder identity     | `(chunk_id, embedder)` PK + `dim` column                      | Makes the D11 bake-off a query and re-embedding a re-run.                                                                                                                                                    |

**Alternative rejected:** a single `chunks` table with an inline `embedding vector(1024)` column. Simpler and one fewer join, but the embedder becomes implicit and the D5 swap is an `ALTER` + full re-index — exactly the "rewrite-class" rigidity D11 warns against. The two-table split costs one join and buys clean versioning.

## The `Embedder` interface

```ts
type EmbedMode = 'document' | 'query'

interface Embedder {
  readonly id: string // e.g. '@cf/baai/bge-m3' — written to embeddings.embedder
  readonly dim: number // e.g. 1024 — written to embeddings.dim
  embed(texts: string[], mode: EmbedMode): Promise<number[][]>
}
```

- **`FakeEmbedder`** — deterministic: hashes each input to a seeded, unit-normalized 1024-vector. Identical text → identical vector. Used in CI and unit/integration tests; needs no credentials. It tests _pipeline mechanics_ (upsert, FTS, KNN ordering on seeded vectors), not semantic quality.
- **`WorkersAiEmbedder`** — calls the Workers AI REST API for `@cf/baai/bge-m3` (account id + API token from env). Produces the real co-located vectors. Used by `index:corpus` for real runs (locally and in Phase B).
- **`EmbedMode`** is in the interface even though `bge-m3` ignores it, because the Gemini-family D5 candidates need the document/query distinction ("asymmetric retrieval," D11). Designing it in now means the bake-off adds a sibling file, not a reshape.

> The exact Workers AI REST request/response shape and the `pg`/HNSW DDL specifics will be pinned in the implementation plan via `find-docs`; the shapes above are the architecture, not the final wire format.

## The store boundary

D11 locks **one unified Postgres store** (dense + sparse together) and rejected a separate vector DB. So Postgres is encapsulated as a cohesive module, `src/retrieval/store`, that owns **all** database access — connection, migrations, SQL — and exposes only **domain-typed** functions through `#/retrieval`. Nothing outside it sees `pg`, SQL, or a table row.

```ts
// what callers see — domain types in, domain types out
type SearchHit = { chunk: Chunk; rank: number; score: number } // rank is 1-based

upsertChunks(chunks: Chunk[], vectors: EmbeddedVectors): Promise<void> // idempotent
denseSearch(queryVec: number[], k: number, embedder: string): Promise<SearchHit[]>
sparseSearch(query: string, k: number): Promise<SearchHit[]>
```

**Dependency direction is the whole point.** The store is the _stable, locked_ thing (D11); the embedder is the _varying_ thing (D5). The stable thing must not depend on the varying one — so the **store never imports the embedder**. `denseSearch` takes a query _vector_, not text: turning text into a vector is the embedder's job, and composing "embed the query, then search" is a thin layer _above_ both (used by the read-primitive entry point and the integration test). `sparseSearch` takes text, because Postgres FTS tokenizes server-side — the asymmetry is correct, not an oversight.

**`SearchHit` is shaped for the next slice.** It carries `rank` because RRF (next slice) fuses on rank, not raw score — cosine distance and `ts_rank` are not cross-comparable. That makes RRF a _pure function over two `SearchHit[]` lists_ with zero database knowledge — the isolation paying off a slice early.

**What stays concrete (deliberate non-abstractions, the same YAGNI bar as everywhere else):**

- Hand-written SQL — no ORM or query builder (it is two tables).
- A tiny forward-only migration runner over ordered `.sql` files, tracked in a `schema_migrations` table — no migration framework. Enough to make a future D5 different-dimension column a clean, reviewable migration.
- The store is **functions over an injected `pg` Pool**, not a class — and **not a keyword-`interface`**. An interface waits for a real second implementation: the exact bar `Embedder` cleared (two impls today) and the store has not (one, and its only alternative was rejected).

**Rejected: a `VectorStore` swap interface.** Tempting by symmetry with `Embedder`, but wrong on the axis of variation. D11 rejected Cloudflare Vectorize _specifically_ so dense + BM25 stay in one store and RRF is a single query, not a cross-store join. A type named `VectorStore` models the **dense half alone** — the very seam D11 forbids — and would be a one-implementation interface inviting a future split of vectors and FTS across systems. Encapsulation (the cohesive module above) delivers the isolation; modeling a false seam does not.

**Connection — one client, two sources.** `store/client.ts` yields a `pg` Pool from `DATABASE_URL` in Node (the offline CLI + tests) and from `env.HYPERDRIVE.connectionString` inside the Worker (Phase B, `nodejs_compat`). The query functions take the pool as an argument, so tests inject the Testcontainers pool directly.

## Index job + read primitives (data flow)

```text
corpus/ca/chunks/*.json   (committed chunk artifact — input)
   │  validate against chunkDocumentSchema (#/shared)
   │  embed each chunk.embeddingInput   (FakeEmbedder in CI · WorkersAiEmbedder for real)
   ▼  src/retrieval/index-corpus.ts  (thin orchestrator: read → embed → store.upsertChunks)
store boundary (src/retrieval/store — owns all Postgres)
   ├─ chunks      (row per chunk; fts generated column)   ── GIN(fts)
   └─ embeddings  (row per chunk × embedder; vec)          ── HNSW(vec, cosine)
   │  store.upsertChunks is idempotent — re-running replaces, never duplicates
   ▼  read primitives — domain-typed (SearchHit[]), prove each index
denseSearch(queryVec, k, embedder) → SELECT … ORDER BY vec <=> $1::vector LIMIT k  (WHERE embedder = $2)
sparseSearch(query, k)             → websearch_to_tsquery('english', $1) … ORDER BY ts_rank(fts, …) LIMIT k
   ▲  compose above the store:  denseSearch(embedder.embed([q], 'query')[0], k, embedder.id)
```

`index-corpus.ts` stays a **thin orchestrator** — read artifacts, embed, hand rows to `store.upsertChunks`. Each piece (embedder, store, orchestrator) is independently testable; the orchestrator holds no SQL and no model logic.

## Testing & the "done" bar

- **Unit (no DB):** `FakeEmbedder` determinism + normalization; the store's row↔domain mapping (`Chunk` / `SearchHit`); the FTS/`tsquery` and KNN SQL builders.
- **Integration (real Postgres + pgvector via Testcontainers):** spin a `pgvector/pgvector` container → migrate → `index:corpus` a small fixture with `FakeEmbedder` → embed a query with the same `FakeEmbedder` and assert `denseSearch(queryVec, …)` returns the seeded-nearest chunk and `sparseSearch(text, …)` returns a chunk containing the query term, and that a re-run is idempotent (row counts stable).

**Why Testcontainers (not a CI service container):** it auto-spins the container in _both_ local `pnpm check` and CI, preserving the project's documented **"clean local `pnpm check` ⇒ clean CI"** invariant. Cost: `pnpm check` now requires Docker running locally. Accepted deliberately for that invariant.

## Repo layout

```text
src/
  retrieval/
    embedder/           # the varying dependency (D5 bake-off)
      types.ts          # Embedder interface + EmbedMode
      fake.ts           # FakeEmbedder (deterministic; CI)
      workers-ai.ts     # WorkersAiEmbedder (@cf/baai/bge-m3 via REST)
    store/              # the unified store boundary — owns ALL Postgres access
      client.ts         # pg Pool: DATABASE_URL (Node) | Hyperdrive (Worker)
      migrate.ts        # tiny forward-only .sql runner + schema_migrations
      migrations/
        001_chunks.sql
        002_embeddings.sql
      chunk-store.ts    # upsertChunks() · denseSearch() · sparseSearch() → domain types
      types.ts          # SearchHit, EmbeddedVectors (no SQL / row leak)
    index-corpus.ts     # thin orchestrator: artifacts → embed → store.upsertChunks
    index.ts            # public surface (#/retrieval): store reads + types
    + unit tests + an integration suite (Testcontainers)
```

`corpus/` stays a top-level Node-side input (never enters the Worker bundle), exactly as the chunking slice established; `index:corpus` reads it and writes Postgres rows.

**Tooling / new dependencies** (exact-pinned, per D9): `pg` + `@types/pg` (the Postgres client, the D10 choice) and `@testcontainers/postgresql` (dev-only, integration tests). The Workers AI REST call uses `fetch` — no SDK. Two new scripts:

```json
"db:migrate":   "tsx src/retrieval/store/migrate.ts",
"index:corpus": "tsx src/retrieval/index-corpus.ts",
```

## Acceptance criteria

### Phase A (done = all green, CI-gated)

- `pnpm run db:migrate` applies the schema (idempotent) to a Postgres+pgvector.
- `pnpm run index:corpus` populates **227** `chunks` rows + **227** `embeddings` rows (embedder `@cf/baai/bge-m3`, dim 1024) with the FTS column filled; re-running is idempotent (no duplicates).
- The Testcontainers integration suite is green: `denseSearch` and `sparseSearch` each return sane top-k on a seeded fixture, and re-index is idempotent — all with `FakeEmbedder`, no cloud creds.
- One manual developer sanity-eyeball (real Cloudflare token, real corpus into local PG): a sample question's top-k are plausible §2695.7 subsections. _Sane, not scored — scoring is M3._
- `pnpm check` (typecheck + lint with the import-boundary rule + format + markdown + test) and `pnpm run build` are green; `src/retrieval` exposes its public surface via `index.ts`; no Postgres/embedding code leaks into the client bundle.

### Phase B (done = proven on the real store)

- pgvector enabled on Supabase; migrations applied; `index:corpus` run once against Supabase with real `bge-m3`.
- A tiny Worker route runs `denseSearch` over Hyperdrive from the Worker runtime and returns sane top-k — proving `pg` + `nodejs_compat` + Hyperdrive and the in-Worker `env.AI` query-embedding path.

## Corpus currency & updates

The store is a pure function of the committed chunk artifact + the chosen embedder. A corpus refresh flows through the existing chain (`parse:corpus` → `chunk:corpus` → `validate:*`) and then `db:migrate` + `index:corpus` re-populates. Because the embedder is recorded per row (`embeddings.embedder` / `dim`), a D5 embedder change or a legal amendment is a re-run with a clear provenance trail, never an opaque rebuild.

## Out of scope (deferred, not dropped)

RRF fusion · reranking (Workers AI `bge-reranker-base`, T3/D11) · the agentic retrieval loop + query-complexity gate (D3) · answer generation + refuse-if-unsupported guard · the D5 embedding-model bake-off _decision_ and dimension/index tuning · scored retrieval quality + the DOI-exam golden set (M3) · query-rewriting · New York (D12 deferred second state).

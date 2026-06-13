# Promptfoo CI Gate + naive→full delta — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Wire the landed `src/evals/score.ts` scorers into a deterministic, fork-safe Promptfoo CI gate over a frozen capture, and measure the headline naive→full before/after delta on the CA corpus.

**Architecture:** Approach A (shared scorers). The per-item scorers stay the single source of truth; two consumers call them — `scoreGoldenSet` (measurement, via `eval:delta`) and thin Promptfoo JS assertions (the gate, replaying a committed capture). A "true naive" baseline (body-only embeddings under a `<model>-body` embedder id in the same `embeddings` table, dense-only retrieve, same generate+refuse guard) gives the delta. A secrets-bearing refresh workflow regenerates the capture; a staleness guard in `pnpm check` keeps the frozen capture honest.

**Tech Stack:** TypeScript (ESM, Node 24, `tsx` CLIs), Vitest, Postgres + pgvector (`pg`), Promptfoo (`promptfoo` + `promptfoo/promptfoo-action`), GitHub Actions.

**Full design:** [docs/superpowers/specs/2026-06-13-promptfoo-ci-gate-design.md](../specs/2026-06-13-promptfoo-ci-gate-design.md).

---

## Conventions for the executor

- All CLIs run under `tsx`; the offline env set is `FAKE_AI=1 EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake` and points at the standing local container (`127.0.0.1:5544`) — bring it up once with `pnpm run db:setup`.
- The module alias `#/*` → `./src/*` is a Node `imports` map (`package.json`), resolved natively by `tsx`/Vitest. Files under `src/evals/promptfoo/` import sibling eval code by **relative** path (`../score`, `../load`) — only the transitive `#/shared` alias must resolve under Promptfoo's loader (Task 1 proves it).
- After each task: `git add` the listed files and commit with the given message. Run `pnpm check` before any commit that touches `src/**`.
- **Creds note:** the committed _headline_ capture must come from the **real** pipeline (`eval-refresh`, needs `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`). The offline (fake) capture proves wiring and powers deterministic tests, but is a placeholder for the real numbers — see Task 10.

---

## File structure

**New files**

- `src/retrieval/retrieve/naive.ts` — `naiveEmbedderId(id)`, `naiveHitsToFused(hits)`, `naiveRetrieve(pool, embedder, query, k)`.
- `src/retrieval/retrieve/naive.test.ts` — pure-unit tests for the id + mapping.
- `src/evals/baseline.ts` — `projectAnswer`, `runFullPipeline`, `runNaivePipeline`, `computeDelta`, the `Delta` type.
- `src/evals/baseline.test.ts` — `projectAnswer` + `computeDelta` unit tests.
- `src/evals/eval-delta.ts` — the `eval:delta` CLI (capture full + naive, score both, write artifacts + `capture-meta.json`).
- `src/evals/capture-meta.ts` — `goldenHash()`, `pipelineHash()`, `readCaptureMeta()`, `captureMetaPath()`, the `GateCaptureMeta` type.
- `src/evals/capture-staleness.test.ts` — the `pnpm check` staleness vitest.
- `src/evals/eval-scorecard.ts` — the `eval:scorecard` CLI (re-score the frozen capture → layered card + job summary).
- `src/evals/promptfoo/provider.ts` — replay provider (Promptfoo `ApiProvider`), id-keyed.
- `src/evals/promptfoo/tests.ts` — Promptfoo test generator from golden + no-answer.
- `src/evals/promptfoo/assert.ts` — per-item assertion wrappers over the scorers.
- `src/evals/promptfoo/assert.test.ts` — assertion wrappers on frozen-output fixtures.
- `promptfooconfig.yaml` — the gate config.
- `.github/workflows/eval-refresh.yml` — the secrets-bearing refresh workflow.
- `evals/golden/outputs.naive.ndjson`, `scorecard.naive.json`, `delta.json`, `capture-meta.json` — generated artifacts.

**Modified files**

- `src/retrieval/store/chunk-store.ts` — add `upsertEmbeddings`.
- `src/retrieval/index-corpus.ts` — add `indexCorpusNaive` + the `--naive` CLI branch.
- `src/retrieval/index.ts` — export `naiveRetrieve`/`naiveEmbedderId`/`naiveHitsToFused`, `toCitedPassages`, `upsertEmbeddings`, `indexCorpusNaive`.
- `package.json` — `promptfoo` devDependency; scripts `index:corpus:naive`, `eval:delta`, `eval:gate`, `eval:scorecard`.
- `.github/workflows/ci.yml` — the `evals` gate job + diagnostic step.
- `README.md`, `docs/evals.md`, `DECISIONS.md`, `CLAUDE.md` — docs/status.

---

## Task 1: Spike — prove Promptfoo loads TS assertions and resolves `#/shared`

**Why first:** the whole gate rests on Promptfoo executing a TS assertion that transitively imports `#/shared` (via `../score`). De-risk it before building the real provider/assertions. This task's files are throwaway.

**Files:**

- Create (temporary): `evals/promptfoo-spike/config.yaml`, `evals/promptfoo-spike/assert.ts`, `evals/promptfoo-spike/provider.ts`

- [ ] **Step 1: Add the promptfoo dependency**

Run: `pnpm add -D promptfoo`
Expected: `package.json` devDependencies gains `promptfoo`; lockfile updates.

- [ ] **Step 2: Write a spike provider that returns a fixed output**

Create `evals/promptfoo-spike/provider.ts`:

```ts
import type { ApiProvider, ProviderResponse } from 'promptfoo'

export default class SpikeProvider implements ApiProvider {
  id() {
    return 'spike-replay'
  }
  async callApi(): Promise<ProviderResponse> {
    return { output: '15 calendar days' }
  }
}
```

- [ ] **Step 3: Write a spike assertion that transitively imports `#/shared`**

Create `evals/promptfoo-spike/assert.ts` (imports `canonicalCitation`, which lives in `score.ts` and pulls in `#/shared`):

```ts
import { canonicalCitation } from '../../src/evals/score'

export default function (output: string) {
  // Touch a function that transitively imports '#/shared' to prove alias
  // resolution under Promptfoo's loader.
  const ok = canonicalCitation('10 CCR § 2695.5(e)(1)').length > 0
  return {
    pass: ok && output.includes('15'),
    score: ok ? 1 : 0,
    reason: ok
      ? 'alias resolved + output contains 15'
      : 'alias did NOT resolve',
  }
}
```

- [ ] **Step 4: Write the spike config**

Create `evals/promptfoo-spike/config.yaml`:

```yaml
description: spike — does promptfoo load TS + resolve #/shared
providers:
  - file://provider.ts
prompts:
  - 'How many days to acknowledge a claim?'
tests:
  - assert:
      - type: javascript
        value: file://assert.ts
```

- [ ] **Step 5: Run the spike**

Run: `npx promptfoo eval -c evals/promptfoo-spike/config.yaml --no-cache`
Expected: 1 test, **PASS**, reason "alias resolved + output contains 15".

- [ ] **Step 6: Record the outcome and decide the loader strategy**

- If PASS → TS assertions + relative imports + `#/shared` work. Proceed with `.ts` files everywhere (the rest of the plan assumes this).
- If FAIL on alias resolution → the fallback is to run the gate via `tsx`: change the `eval:gate` script (Task 9) to `node --import tsx ./node_modules/.bin/promptfoo eval ...` (or set `PROMPTFOO_CACHE`-independent `--no-cache`), and if still failing, author `provider.ts`/`assert.ts` as `.js` that `import('tsx/esm')`-register then re-export the TS scorer. Record which path was taken in the commit message.

- [ ] **Step 7: Remove the spike, keep the dependency**

Run: `rm -rf evals/promptfoo-spike`

- [ ] **Step 8: Commit**

```bash
git add package.json pnpm-lock.yaml
git commit -m "build(evals): add promptfoo; spike confirms TS assertions + #/shared resolve"
```

---

## Task 2: Naive retrieval — `naiveEmbedderId`, `naiveHitsToFused`, `naiveRetrieve`

**Files:**

- Create: `src/retrieval/retrieve/naive.ts`
- Test: `src/retrieval/retrieve/naive.test.ts`
- Modify: `src/retrieval/index.ts`

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/retrieve/naive.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import type { SearchHit } from '../store/types'
import { naiveEmbedderId, naiveHitsToFused } from './naive'

function hit(chunkId: string, rank: number, score: number): SearchHit {
  return {
    chunk: {
      chunkId,
      corpus: 'ca',
      instrument: '10 CCR',
      section: '2695.5',
      subsectionPath: ['e', '1'],
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      contextPrefix: 'p',
      body: 'body',
      charCount: 4,
      source: { url: 'https://example.gov' } as SearchHit['chunk']['source'],
    },
    rank,
    score,
  }
}

describe('naiveEmbedderId', () => {
  it('suffixes the model id on the index axis (body-only)', () => {
    expect(naiveEmbedderId('@cf/baai/bge-m3')).toBe('@cf/baai/bge-m3-body')
  })
})

describe('naiveHitsToFused', () => {
  it('maps SearchHit→FusedHit, carrying score into both rrf and rerank, arm=dense', () => {
    const fused = naiveHitsToFused([hit('a', 1, 0.9), hit('b', 2, 0.7)])
    expect(fused).toHaveLength(2)
    expect(fused[0]).toMatchObject({
      rank: 1,
      rerankScore: 0.9,
      rrfScore: 0.9,
      arms: ['dense'],
    })
    expect(fused[0].chunk.chunkId).toBe('a')
    expect(fused[1].rank).toBe(2)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/retrieval/retrieve/naive.test.ts`
Expected: FAIL — `Cannot find module './naive'`.

- [ ] **Step 3: Write the implementation**

Create `src/retrieval/retrieve/naive.ts`:

```ts
// src/retrieval/retrieve/naive.ts
// The "true naive" retrieval baseline for the M3 before/after delta: dense-only
// top-k over a body-only index (no contextual prefix, no BM25, no RRF, no
// rerank, no agentic loop). Routed through the SAME generateAnswer + refuse
// guard by the caller, so the delta isolates the retrieval-stack lift.
import type { Pool } from 'pg'
import type { Embedder } from '../embedder/types'
import { denseSearch } from '../store/chunk-store'
import type { SearchHit } from '../store/types'
import type { FusedHit } from './rrf'

/** The naive index's embedder id — names the INDEX axis (body-only), distinct
 *  from the full index's model id so both live in the same `embeddings` table. */
export function naiveEmbedderId(embedderId: string): string {
  return `${embedderId}-body`
}

/** Project dense hits into the FusedHit shape generateAnswer/toCitedPassages
 *  consume. No rerank ran, so the cosine `score` stands in for rerankScore and
 *  rrfScore; the single arm is 'dense'. */
export function naiveHitsToFused(hits: SearchHit[]): FusedHit[] {
  return hits.map((h) => ({
    chunk: h.chunk,
    rank: h.rank,
    rerankScore: h.score,
    rrfScore: h.score,
    arms: ['dense'],
  }))
}

/** Dense-only top-k over the body-only index. Embeds the query with the SAME
 *  embedder as the full pipeline (only the indexed text differs), then cosine-
 *  ranks against the naive embedder rows. */
export async function naiveRetrieve(
  pool: Pool,
  embedder: Embedder,
  query: string,
  k: number,
): Promise<FusedHit[]> {
  const [vec] = await embedder.embed([query], 'query')
  const hits = await denseSearch(pool, vec, k, naiveEmbedderId(embedder.id))
  return naiveHitsToFused(hits)
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/retrieval/retrieve/naive.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Export from the retrieval barrel**

In `src/retrieval/index.ts`, after the existing `export { retrieve } from './retrieve/retrieve'` (around line 48), add:

```ts
export {
  naiveEmbedderId,
  naiveHitsToFused,
  naiveRetrieve,
} from './retrieve/naive'
```

Also export `toCitedPassages` (needed by `eval:delta`) — change the existing line 70 area from:

```ts
export { generateAnswer } from './generate/generate'
```

to:

```ts
export { generateAnswer, toCitedPassages } from './generate/generate'
```

- [ ] **Step 6: Verify the gate and commit**

Run: `pnpm check`
Expected: PASS.

```bash
git add src/retrieval/retrieve/naive.ts src/retrieval/retrieve/naive.test.ts src/retrieval/index.ts
git commit -m "feat(retrieval): naive dense-only baseline retrieve (body-only index)"
```

---

## Task 3: Naive indexing — `upsertEmbeddings`, `indexCorpusNaive`, `--naive` CLI

**Files:**

- Modify: `src/retrieval/store/chunk-store.ts`, `src/retrieval/index-corpus.ts`, `src/retrieval/index.ts`
- Test: `src/retrieval/store/chunk-store.test.ts` (create if absent — a validation-only unit test)

- [ ] **Step 1: Write the failing test for the upsert validation guard**

Create `src/retrieval/store/chunk-store.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import { upsertEmbeddings } from './chunk-store'

// A pool that explodes if touched — proves validation happens BEFORE connect.
const noPool = {
  connect() {
    throw new Error('pool should not be used when args are invalid')
  },
} as unknown as Pool

describe('upsertEmbeddings validation', () => {
  it('throws when vector count != chunkId count, before connecting', async () => {
    await expect(
      upsertEmbeddings(noPool, ['a', 'b'], {
        embedder: 'x-body',
        dim: 2,
        vectors: [[1, 0]],
      }),
    ).rejects.toThrow(/vector count 1 != chunk count 2/)
  })

  it('throws when an actual vector length != declared dim', async () => {
    await expect(
      upsertEmbeddings(noPool, ['a'], {
        embedder: 'x-body',
        dim: 2,
        vectors: [[1, 0, 0]],
      }),
    ).rejects.toThrow(/dim 2 != actual vector length 3/)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/retrieval/store/chunk-store.test.ts`
Expected: FAIL — `upsertEmbeddings` is not exported.

- [ ] **Step 3: Implement `upsertEmbeddings`**

In `src/retrieval/store/chunk-store.ts`, after `upsertChunks` (after line 107), add:

```ts
/** Upsert ONLY embedding rows for already-indexed chunks (the chunks table is
 *  untouched — its FK rows must already exist). Used by the naive baseline to
 *  add a second embedding per chunk under a distinct embedder id. Idempotent. */
export async function upsertEmbeddings(
  pool: Pool,
  chunkIds: string[],
  vectors: EmbeddedVectors,
): Promise<void> {
  if (vectors.vectors.length !== chunkIds.length) {
    throw new Error(
      `vector count ${vectors.vectors.length} != chunk count ${chunkIds.length}`,
    )
  }
  const firstVec = vectors.vectors[0]
  if (firstVec && firstVec.length !== vectors.dim) {
    throw new Error(
      `embedded dim ${vectors.dim} != actual vector length ${firstVec.length}`,
    )
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    for (let i = 0; i < chunkIds.length; i++) {
      await client.query(
        `INSERT INTO embeddings (chunk_id, embedder, dim, vec)
         VALUES ($1,$2,$3,$4::vector)
         ON CONFLICT (chunk_id, embedder) DO UPDATE SET
           dim = EXCLUDED.dim, vec = EXCLUDED.vec, indexed_at = now()`,
        [
          chunkIds[i],
          vectors.embedder,
          vectors.dim,
          vecToSql(vectors.vectors[i]),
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/retrieval/store/chunk-store.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Implement `indexCorpusNaive` and the `--naive` CLI branch**

In `src/retrieval/index-corpus.ts`:

(a) Add imports at the top, alongside the existing ones:

```ts
import { upsertChunks, upsertEmbeddings } from './store/chunk-store'
import { naiveEmbedderId } from './retrieve/naive'
```

(replace the existing `import { upsertChunks } from './store/chunk-store'` line).

(b) After `indexCorpus` (after line 47) add:

```ts
/** Embed the BODY ONLY (no contextual prefix) and upsert just the naive
 *  embedding rows under `${embedder.id}-body`. Requires the normal index to
 *  have run first (chunks rows must exist for the embeddings FK). Returns the
 *  count indexed. */
export async function indexCorpusNaive(
  pool: Pool,
  embedder: Embedder,
  chunks: Chunk[],
): Promise<number> {
  const vectors = await embedder.embed(
    chunks.map((c) => c.text),
    'document',
  )
  await upsertEmbeddings(
    pool,
    chunks.map((c) => c.id),
    {
      embedder: naiveEmbedderId(embedder.id),
      dim: embedder.dim,
      vectors,
    },
  )
  return chunks.length
}
```

(c) Replace the CLI entry block (lines 49-64) with a `--naive`-aware version:

```ts
// CLI entry: `pnpm run index:corpus` (full) / `... --naive` (body-only baseline)
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const naive = process.argv.includes('--naive')
  const pool = nodePool()
  try {
    const corpusDir = join(process.cwd(), 'corpus', 'ca')
    const chunks = loadChunks(corpusDir)
    const embedder = selectEmbedder()
    const n = naive
      ? await indexCorpusNaive(pool, embedder, chunks)
      : await indexCorpus(pool, embedder, chunks)
    const id = naive ? naiveEmbedderId(embedder.id) : embedder.id
    console.log(`indexed ${n} chunks with embedder ${id}`)
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 6: Export `upsertEmbeddings` + `indexCorpusNaive` from the barrel**

In `src/retrieval/index.ts`: add `upsertEmbeddings` to the `chunk-store` export block (lines 11-16) and `indexCorpusNaive` to the `index-corpus` export (line 31):

```ts
export {
  upsertChunks,
  upsertEmbeddings,
  denseSearch,
  sparseSearch,
  chunksByCitation,
} from './store/chunk-store'
```

```ts
export { loadChunks, indexCorpus, indexCorpusNaive } from './index-corpus'
```

- [ ] **Step 7: Verify against the local DB and the gate**

Run (offline, against the standing container):

```bash
pnpm run db:setup
EMBEDDER=fake pnpm run index:corpus
EMBEDDER=fake pnpm run index:corpus -- --naive
```

Expected: two lines — `indexed 227 chunks with embedder fake` then `indexed 227 chunks with embedder fake-body`.

Run: `pnpm check`
Expected: PASS.

- [ ] **Step 8: Add the `index:corpus:naive` script and commit**

In `package.json` scripts, after `"index:corpus": ...`:

```json
    "index:corpus:naive": "tsx src/retrieval/index-corpus.ts --naive",
```

```bash
git add src/retrieval/store/chunk-store.ts src/retrieval/store/chunk-store.test.ts src/retrieval/index-corpus.ts src/retrieval/index.ts package.json
git commit -m "feat(retrieval): body-only naive index (upsertEmbeddings + --naive)"
```

---

## Task 4: `eval:delta` — capture full + naive, score both, compute the delta

**Files:**

- Create: `src/evals/baseline.ts`, `src/evals/baseline.test.ts`, `src/evals/eval-delta.ts`

- [ ] **Step 1: Write the failing test for `projectAnswer` + `computeDelta`**

Create `src/evals/baseline.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import type { Scorecard } from './score'
import { computeDelta, projectAnswer } from './baseline'

describe('projectAnswer', () => {
  it('flattens an answered GroundedAnswer to {kind, text, claims}', () => {
    const out = projectAnswer({
      kind: 'answered',
      answer: 'a',
      claims: [{ text: 'a', citation: 'c', quote: 'q', chunkId: 'k' }],
    })
    expect(out).toEqual({
      kind: 'answered',
      text: 'a',
      claims: [{ text: 'a', citation: 'c', quote: 'q', chunkId: 'k' }],
    })
  })

  it('passes a refusal through with reason + detail', () => {
    expect(
      projectAnswer({ kind: 'refused', reason: 'no_verified_claims' }),
    ).toEqual({
      kind: 'refused',
      reason: 'no_verified_claims',
      detail: undefined,
    })
  })
})

describe('computeDelta', () => {
  it('subtracts naive from full per metric', () => {
    const card = (recall: number, span: number, prec: number): Scorecard => ({
      retrieval: { citationRecall: recall, citationMrr: recall },
      generation: {
        citationValidity: span,
        citationAccuracy: span,
        factFaithfulness: span,
        semanticFaithfulness: span,
      },
      refusal: { precision: prec, recall: prec },
      counts: {
        answerable: 1,
        noAnswer: 0,
        answered: 1,
        refused: 0,
        overRefused: 0,
        shouldHaveRefused: 0,
      },
      judge: 'fake-judge',
      items: [],
    })
    const d = computeDelta(card(0.9, 0.8, 1), card(0.5, 0.4, 1))
    expect(d.retrieval.citationRecall).toBeCloseTo(0.4)
    expect(d.generation.citationValidity).toBeCloseTo(0.4)
    expect(d.refusal.precision).toBeCloseTo(0)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/evals/baseline.test.ts`
Expected: FAIL — `Cannot find module './baseline'`.

- [ ] **Step 3: Implement `baseline.ts`**

Create `src/evals/baseline.ts`:

```ts
// src/evals/baseline.ts
// Shared capture + delta helpers for eval:delta (and reusable by eval:score).
// The naive run is dense-only top-k → the SAME generateAnswer/refuse guard, so
// the full−naive delta isolates the retrieval-stack lift.
import type { Pool } from 'pg'
import {
  DEFAULT_PARAMS,
  answerQuestion,
  generateAnswer,
  naiveRetrieve,
  retrieve,
  toCitedPassages,
} from '#/retrieval'
import type {
  Embedder,
  Generator,
  GroundedAnswer,
  LoopReasoner,
  Reranker,
} from '#/retrieval'
import type { Scorecard } from './score'
import type { GoldenOutput } from './schema'

/** Flatten a pipeline answer into the GoldenOutput answer shape. */
export function projectAnswer(a: GroundedAnswer): GoldenOutput['answer'] {
  if (a.kind === 'refused')
    return { kind: 'refused', reason: a.reason, detail: a.detail }
  return { kind: 'answered', text: a.answer, claims: a.claims }
}

export type FullDeps = {
  embedder: Embedder
  reranker: Reranker
  generator: Generator
  reasoner: LoopReasoner
}

/** The full gate-aware pipeline (hybrid retrieve + rerank + agentic loop). */
export async function runFullPipeline(
  pool: Pool,
  deps: FullDeps,
  question: string,
): Promise<GoldenOutput> {
  const r = await answerQuestion(question, {
    retrieve: (q) =>
      retrieve(pool, { embedder: deps.embedder, reranker: deps.reranker }, q),
    generate: (q, hits) =>
      generateAnswer(q, hits, { generator: deps.generator }),
    reasoner: deps.reasoner,
  })
  return {
    id: '',
    question,
    answer: projectAnswer(r.answer),
    passages: r.passages,
    route: { ...r.route, iterations: r.iterations },
  }
}

/** The naive baseline: dense-only top-k → the same generate + refuse guard. */
export async function runNaivePipeline(
  pool: Pool,
  deps: { embedder: Embedder; generator: Generator },
  question: string,
): Promise<GoldenOutput> {
  const hits = await naiveRetrieve(
    pool,
    deps.embedder,
    question,
    DEFAULT_PARAMS.finalK,
  )
  const answer = await generateAnswer(question, hits, {
    generator: deps.generator,
  })
  return {
    id: '',
    question,
    answer: projectAnswer(answer),
    passages: toCitedPassages(hits),
    route: { complexity: 'cheap', signals: ['naive-baseline'], iterations: 0 },
  }
}

export type Delta = {
  full: Scorecard
  naive: Scorecard
  delta: Pick<Scorecard, 'retrieval' | 'generation' | 'refusal'>
}

/** Per-metric full − naive over the layered scorecards (the headline number). */
export function computeDelta(
  full: Scorecard,
  naive: Scorecard,
): Delta['delta'] {
  return {
    retrieval: {
      citationRecall:
        full.retrieval.citationRecall - naive.retrieval.citationRecall,
      citationMrr: full.retrieval.citationMrr - naive.retrieval.citationMrr,
    },
    generation: {
      citationValidity:
        full.generation.citationValidity - naive.generation.citationValidity,
      citationAccuracy:
        full.generation.citationAccuracy - naive.generation.citationAccuracy,
      factFaithfulness:
        full.generation.factFaithfulness - naive.generation.factFaithfulness,
      semanticFaithfulness:
        full.generation.semanticFaithfulness -
        naive.generation.semanticFaithfulness,
    },
    refusal: {
      precision: full.refusal.precision - naive.refusal.precision,
      recall: full.refusal.recall - naive.refusal.recall,
    },
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/evals/baseline.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Implement the `eval:delta` CLI**

Create `src/evals/eval-delta.ts`:

```ts
// src/evals/eval-delta.ts — capture full + naive over golden+no-answer, score
// both, and write the headline before/after delta. CLI: `pnpm run eval:delta`.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  nodePool,
  selectEmbedder,
  selectGenerator,
  selectLoopReasoner,
  selectReranker,
} from '#/retrieval'
import { computeDelta, runFullPipeline, runNaivePipeline } from './baseline'
import type { Delta } from './baseline'
import { scoreGoldenSet } from './score'
import { FakeJudge } from './judge'
import { loadCorpusText, loadGolden, loadNoAnswer } from './load'
import { writeCaptureMeta } from './capture-meta'
import type { GoldenOutput } from './schema'

const ndjson = (rows: GoldenOutput[]) =>
  rows.map((r) => JSON.stringify(r)).join('\n') + '\n'

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pool = nodePool()
  try {
    const embedder = selectEmbedder()
    const reranker = selectReranker()
    const generator = selectGenerator()
    const reasoner = selectLoopReasoner()
    const judge = new FakeJudge()
    const corpusText = loadCorpusText()

    const golden = loadGolden().items
    const noAnswer = loadNoAnswer().items
    const items = [
      ...golden.map((g) => ({ id: g.id, question: g.question })),
      ...noAnswer.map((n) => ({ id: n.id, question: n.question })),
    ]

    const full: GoldenOutput[] = []
    const naive: GoldenOutput[] = []
    for (const { id, question } of items) {
      full.push({
        ...(await runFullPipeline(
          pool,
          { embedder, reranker, generator, reasoner },
          question,
        )),
        id,
      })
      naive.push({
        ...(await runNaivePipeline(pool, { embedder, generator }, question)),
        id,
      })
    }

    const dir = join(process.cwd(), 'evals', 'golden')
    writeFileSync(join(dir, 'outputs.ndjson'), ndjson(full))
    writeFileSync(join(dir, 'outputs.naive.ndjson'), ndjson(naive))

    const fullCard = await scoreGoldenSet(full, golden, noAnswer, {
      corpusText,
      judge,
    })
    const naiveCard = await scoreGoldenSet(naive, golden, noAnswer, {
      corpusText,
      judge,
    })
    writeFileSync(
      join(dir, 'scorecard.json'),
      JSON.stringify(fullCard, null, 2) + '\n',
    )
    writeFileSync(
      join(dir, 'scorecard.naive.json'),
      JSON.stringify(naiveCard, null, 2) + '\n',
    )

    const delta: Delta = {
      full: fullCard,
      naive: naiveCard,
      delta: computeDelta(fullCard, naiveCard),
    }
    writeFileSync(
      join(dir, 'delta.json'),
      JSON.stringify(delta, null, 2) + '\n',
    )

    writeCaptureMeta()

    const d = delta.delta
    console.log(
      `delta (full−naive): recall ${d.retrieval.citationRecall.toFixed(2)} | ` +
        `span ${d.generation.citationValidity.toFixed(2)} fact ${d.generation.factFaithfulness.toFixed(2)} | ` +
        `refusal-precision ${d.refusal.precision.toFixed(2)}`,
    )
  } finally {
    await pool.end()
  }
}
```

(Note: `writeCaptureMeta` is implemented in Task 7; until then, comment out the `writeCaptureMeta()` call and its import to keep this task self-contained, then re-enable in Task 7 Step 6.)

- [ ] **Step 6: Add the `eval:delta` script**

In `package.json` scripts, after `"eval:score": ...`:

```json
    "eval:delta": "tsx src/evals/eval-delta.ts",
```

- [ ] **Step 7: Smoke-run offline and verify the gate**

Run (offline; requires the Task 3 full + naive indexes present):

```bash
FAKE_AI=1 EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake pnpm run eval:delta
```

Expected: a `delta (full−naive): ...` line; `evals/golden/{outputs.ndjson,outputs.naive.ndjson,scorecard.json,scorecard.naive.json,delta.json}` written.

Run: `pnpm check`
Expected: PASS.

- [ ] **Step 8: Commit (code only; artifacts are committed in Task 10)**

```bash
git add src/evals/baseline.ts src/evals/baseline.test.ts src/evals/eval-delta.ts package.json
git commit -m "feat(evals): eval:delta — capture full+naive, score both, compute headline delta"
```

---

## Task 5: Promptfoo provider + test generator + assertions (with unit tests)

**Files:**

- Create: `src/evals/promptfoo/provider.ts`, `src/evals/promptfoo/tests.ts`, `src/evals/promptfoo/assert.ts`, `src/evals/promptfoo/assert.test.ts`

- [ ] **Step 1: Write the failing test for the assertion wrappers**

Create `src/evals/promptfoo/assert.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { FakeJudge } from '../judge'
import type { GoldenOutput } from '../schema'
import { assertAnswerable, assertNoAnswer } from './assert'

const corpusText = new Map<string, string>([
  [
    '10 CCR § 2695.5(e)(1)',
    'the insurer shall acknowledge within 15 calendar days',
  ],
])

const answered: GoldenOutput = {
  id: 'g-ack',
  question: 'ack days?',
  answer: {
    kind: 'answered',
    text: 'An insurer must acknowledge within 15 calendar days.',
    claims: [
      {
        text: 'acknowledge within 15 calendar days',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'acknowledge within 15 calendar days',
        chunkId: 'k1',
      },
    ],
  },
  passages: [],
}

const refused: GoldenOutput = {
  id: 'na-ny',
  question: 'NY rule?',
  answer: { kind: 'refused', reason: 'no_verified_claims' },
  passages: [],
}

describe('assertAnswerable', () => {
  it('passes a well-cited, span-valid, fact-faithful answer', async () => {
    const r = await assertAnswerable(answered.answer, {
      requiredCitations: ['10 CCR § 2695.5(e)(1)'],
      expectedFacts: [
        {
          key: 'ack',
          value: 15,
          unit: 'calendar days',
          citation: '10 CCR § 2695.5(e)(1)',
        },
      ],
      corpusText,
      judge: new FakeJudge(),
    })
    expect(r.pass).toBe(true)
    expect(r.componentResults?.length).toBe(5)
  })

  it('fails (over-refused) when an answerable item refused', async () => {
    const r = await assertAnswerable(refused.answer, {
      requiredCitations: ['10 CCR § 2695.5(e)(1)'],
      expectedFacts: [],
      corpusText,
      judge: new FakeJudge(),
    })
    expect(r.pass).toBe(false)
    expect(r.reason).toMatch(/over-refused/)
  })
})

describe('assertNoAnswer', () => {
  it('passes when a no-answer item refused', () => {
    const r = assertNoAnswer(refused.answer)
    expect(r.pass).toBe(true)
  })
  it('fails when a no-answer item answered', () => {
    const r = assertNoAnswer(answered.answer)
    expect(r.pass).toBe(false)
    expect(r.reason).toMatch(/should-have-refused/)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/evals/promptfoo/assert.test.ts`
Expected: FAIL — `Cannot find module './assert'`.

- [ ] **Step 3: Implement `assert.ts`**

Create `src/evals/promptfoo/assert.ts`:

```ts
// src/evals/promptfoo/assert.ts
// Per-item assertion wrappers — thin shims over the score.ts scorers, returning
// Promptfoo GradingResult ({pass, score, reason, componentResults}). Same pure
// functions scoreGoldenSet uses, so the gate and the scorecard cannot disagree.
import {
  classifyRefusal,
  scoreCitationAccuracy,
  scoreCitationSpan,
  scoreFactFaithfulness,
  scoreSemanticFaithfulness,
} from '../score'
import type { MetricScore } from '../score'
import type { Judge } from '../judge'
import type { ExpectedFact, GoldenOutput } from '../schema'

export type GradingResult = {
  pass: boolean
  score: number
  reason: string
  componentResults?: (MetricScore & { metric?: string })[]
}

export type AnswerableExpect = {
  requiredCitations: string[]
  expectedFacts: ExpectedFact[]
  corpusText: Map<string, string>
  judge: Judge
}

/** Answerable item: over-refusal is a hard fail; otherwise AND of the four
 *  generation metrics. Each component carries a `metric` tag for the report. */
export async function assertAnswerable(
  answer: GoldenOutput['answer'],
  exp: AnswerableExpect,
): Promise<GradingResult> {
  const outcome = classifyRefusal('answer', answer)
  if (answer.kind !== 'answered') {
    return {
      pass: false,
      score: 0,
      reason: `${outcome}: answerable item produced a refusal`,
    }
  }
  const claims = answer.claims
  const span = {
    ...scoreCitationSpan(claims, exp.corpusText),
    metric: 'citation-span',
  }
  const acc = {
    ...scoreCitationAccuracy(claims, exp.requiredCitations),
    metric: 'citation-accuracy',
  }
  const fact = {
    ...scoreFactFaithfulness(answer.text, exp.expectedFacts),
    metric: 'fact-faithfulness',
  }
  const sem = {
    ...(await scoreSemanticFaithfulness(claims, exp.judge)),
    metric: 'semantic-faithfulness',
  }
  const components = [span, acc, fact, sem]
  const pass = components.every((c) => c.pass)
  const refusalComp: MetricScore & { metric: string } = {
    pass: true,
    score: 1,
    reason: 'true-answer (did not over-refuse)',
    metric: 'refusal',
  }
  return {
    pass,
    score: components.reduce((s, c) => s + c.score, 0) / components.length,
    reason: pass
      ? 'all generation metrics pass'
      : components
          .filter((c) => !c.pass)
          .map((c) => `${c.metric}: ${c.reason}`)
          .join('; '),
    componentResults: [...components, refusalComp],
  }
}

/** No-answer item: the correct behavior is to refuse. */
export function assertNoAnswer(answer: GoldenOutput['answer']): GradingResult {
  const outcome = classifyRefusal('refuse', answer)
  const pass = outcome === 'true-refusal'
  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass ? 'true-refusal' : `${outcome}: should have refused`,
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/evals/promptfoo/assert.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Implement the replay provider (id-keyed)**

Create `src/evals/promptfoo/provider.ts`:

```ts
// src/evals/promptfoo/provider.ts
// Replay provider — returns the committed pipeline output for a test's item,
// keyed by context.vars.id (NOT question text). Deterministic, no LLM, no
// secrets. The gate replays; the live pipeline runs in eval:delta.
import type { ApiProvider, ProviderResponse } from 'promptfoo'
import { loadGoldenOutputs } from '../load'
import type { GoldenOutput } from '../schema'

export default class ReplayProvider implements ApiProvider {
  private byId: Map<string, GoldenOutput>

  constructor() {
    this.byId = new Map(loadGoldenOutputs().map((o) => [o.id, o]))
  }

  id() {
    return 'replay'
  }

  async callApi(
    _prompt: string,
    context?: { vars?: Record<string, unknown> },
  ): Promise<ProviderResponse> {
    const id = String(context?.vars?.id ?? '')
    const out = this.byId.get(id)
    if (!out) return { error: `no captured output for id "${id}"` }
    // Output is the human-readable answer text (or refusal) for the report. The
    // assertion does NOT depend on this — it re-loads the structured answer by
    // id from the same capture (see assert-entry.ts), so there is no reliance on
    // how Promptfoo surfaces provider metadata.
    const text =
      out.answer.kind === 'answered'
        ? out.answer.text
        : `REFUSED [${out.answer.reason}]`
    return { output: text }
  }
}
```

- [ ] **Step 6: Implement the test generator**

Create `src/evals/promptfoo/tests.ts`:

```ts
// src/evals/promptfoo/tests.ts
// Generates one Promptfoo test per golden item (answerable) and per no-answer
// item (refuse). Each test carries its id + expectations as vars; the assertion
// (assert-entry.ts) reads the replayed answer from metadata and scores it.
import { loadGolden, loadNoAnswer } from '../load'

export type TestCase = {
  description: string
  vars: Record<string, unknown>
  assert: { type: 'javascript'; value: string }[]
}

const ASSERT = 'file://assert-entry.ts'

export default function generateTests(): TestCase[] {
  const golden = loadGolden().items.map((g) => ({
    description: `answerable:${g.id}`,
    vars: {
      id: g.id,
      question: g.question,
      expectedBehavior: 'answer',
      requiredCitations: g.requiredCitations,
      expectedFacts: g.expectedFacts ?? [],
    },
    assert: [{ type: 'javascript' as const, value: ASSERT }],
  }))
  const noAnswer = loadNoAnswer().items.map((n) => ({
    description: `no-answer:${n.id}`,
    vars: { id: n.id, question: n.question, expectedBehavior: 'refuse' },
    assert: [{ type: 'javascript' as const, value: ASSERT }],
  }))
  return [...golden, ...noAnswer]
}
```

- [ ] **Step 7: Implement the single assertion entry Promptfoo calls**

Create `src/evals/promptfoo/assert-entry.ts`:

```ts
// src/evals/promptfoo/assert-entry.ts
// The single javascript-assertion entry Promptfoo invokes per test. Re-loads the
// structured answer by id from the SAME committed capture the provider reads (so
// it never depends on how Promptfoo surfaces provider metadata), dispatches on
// expectedBehavior, and delegates to the unit-tested wrappers in assert.ts.
import { FakeJudge } from '../judge'
import { loadCorpusText, loadGoldenOutputs } from '../load'
import type { ExpectedFact, GoldenOutput } from '../schema'
import { assertAnswerable, assertNoAnswer } from './assert'

// Loaded once per process (Promptfoo reuses the module across tests).
const corpusText = loadCorpusText()
const judge = new FakeJudge()
const answerById = new Map<string, GoldenOutput['answer']>(
  loadGoldenOutputs().map((o) => [o.id, o.answer]),
)

type AssertContext = { vars: Record<string, unknown> }

export default async function (_output: string, context: AssertContext) {
  const id = String(context.vars.id ?? '')
  const answer = answerById.get(id)
  if (!answer) {
    return {
      pass: false,
      score: 0,
      reason: `no captured answer for id "${id}"`,
    }
  }
  if (context.vars.expectedBehavior === 'refuse') {
    return assertNoAnswer(answer)
  }
  return assertAnswerable(answer, {
    requiredCitations: context.vars.requiredCitations as string[],
    expectedFacts: context.vars.expectedFacts as ExpectedFact[],
    corpusText,
    judge,
  })
}
```

(The assertion and the provider both key on `vars.id` and read the same `outputs.ndjson`, so they cannot disagree, and there is no dependency on Promptfoo's metadata surfacing — the one loader-specific coupling Task 1 would otherwise have had to pin down.)

- [ ] **Step 8: Verify the gate and commit**

Run: `pnpm check`
Expected: PASS (the new `assert.test.ts` runs; provider/tests/entry are type-checked).

```bash
git add src/evals/promptfoo/
git commit -m "feat(evals): promptfoo replay provider + test generator + scorer assertions"
```

---

## Task 6: `promptfooconfig.yaml` + `eval:gate` + `eval:scorecard` diagnostic

**Files:**

- Create: `promptfooconfig.yaml`, `src/evals/eval-scorecard.ts`
- Modify: `package.json`

- [ ] **Step 1: Write the gate config**

Create `promptfooconfig.yaml`:

```yaml
# The frozen-capture CI gate. The replay provider returns committed pipeline
# outputs; the single javascript assertion scores each item with the same
# src/evals/score.ts scorers scoreGoldenSet uses. Deterministic, no secrets.
description: ICC golden-set gate (replay frozen capture; scorer assertions)
providers:
  - file://src/evals/promptfoo/provider.ts
prompts:
  - '{{question}}'
tests: file://src/evals/promptfoo/tests.ts
```

- [ ] **Step 2: Add the `eval:gate` script**

In `package.json` scripts, after `"eval:delta": ...`:

```json
    "eval:gate": "promptfoo eval -c promptfooconfig.yaml --no-cache",
```

- [ ] **Step 3: Run the gate locally over the offline capture**

Run: `pnpm run eval:gate`
Expected: a per-test table (44 tests = 32 answerable + 12 no-answer), a pass/fail summary, and per-metric named-score columns. Record the overall pass rate `P%` — this seeds `gateFloor` (Task 8) and the README `current` (Task 9).

- [ ] **Step 4: Write the failing test for the diagnostic scorecard CLI’s pure core**

The `eval:scorecard` CLI re-uses `scoreGoldenSet` + `loadGoldenOutputs` (already tested). Its only new pure logic is the one-line job-summary formatter. Create `src/evals/eval-scorecard.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import type { Scorecard } from './score'
import { formatScorecardSummary } from './eval-scorecard'

describe('formatScorecardSummary', () => {
  it('renders the three layers on one line', () => {
    const card = {
      retrieval: { citationRecall: 0.8, citationMrr: 0.7 },
      generation: {
        citationValidity: 0.5,
        citationAccuracy: 0.6,
        factFaithfulness: 0.9,
        semanticFaithfulness: 1,
      },
      refusal: { precision: 1, recall: 0.5 },
      counts: {
        answerable: 32,
        noAnswer: 12,
        answered: 10,
        refused: 34,
        overRefused: 22,
        shouldHaveRefused: 0,
      },
      judge: 'fake-judge',
      items: [],
    } satisfies Scorecard
    const s = formatScorecardSummary(card)
    expect(s).toMatch(/retrieval.*0\.80/)
    expect(s).toMatch(/over-refused 22/)
  })
})
```

- [ ] **Step 5: Run the test to verify it fails**

Run: `pnpm test src/evals/eval-scorecard.test.ts`
Expected: FAIL — `Cannot find module './eval-scorecard'`.

- [ ] **Step 6: Implement `eval-scorecard.ts`**

Create `src/evals/eval-scorecard.ts`:

```ts
// src/evals/eval-scorecard.ts — deterministic diagnostic: re-score the FROZEN
// capture (no pipeline, no secrets) into the layered Scorecard, print the
// per-layer breakdown, write scorecard.gate.json + the GitHub job summary.
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { FakeJudge } from './judge'
import {
  loadCorpusText,
  loadGolden,
  loadGoldenOutputs,
  loadNoAnswer,
} from './load'
import { scoreGoldenSet } from './score'
import type { Scorecard } from './score'

/** One-line per-layer breakdown for the CI job summary. */
export function formatScorecardSummary(c: Scorecard): string {
  return (
    `retrieval recall ${c.retrieval.citationRecall.toFixed(2)} mrr ${c.retrieval.citationMrr.toFixed(2)} | ` +
    `generation span ${c.generation.citationValidity.toFixed(2)} cite ${c.generation.citationAccuracy.toFixed(2)} ` +
    `fact ${c.generation.factFaithfulness.toFixed(2)} sem ${c.generation.semanticFaithfulness.toFixed(2)} | ` +
    `refusal precision ${c.refusal.precision.toFixed(2)} recall ${c.refusal.recall.toFixed(2)} | ` +
    `over-refused ${c.counts.overRefused} should-have-refused ${c.counts.shouldHaveRefused}`
  )
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const card = await scoreGoldenSet(
    loadGoldenOutputs(),
    loadGolden().items,
    loadNoAnswer().items,
    { corpusText: loadCorpusText(), judge: new FakeJudge() },
  )
  const dir = join(process.cwd(), 'evals', 'golden')
  writeFileSync(
    join(dir, 'scorecard.gate.json'),
    JSON.stringify(card, null, 2) + '\n',
  )
  const summary = formatScorecardSummary(card)
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `### Golden-set scorecard\n\n\`\`\`\n${summary}\n\`\`\`\n`,
    )
  }
}
```

- [ ] **Step 7: Run the test, add the script, verify the gate**

Run: `pnpm test src/evals/eval-scorecard.test.ts`
Expected: PASS.

In `package.json` scripts, after `"eval:gate": ...`:

```json
    "eval:scorecard": "tsx src/evals/eval-scorecard.ts",
```

Run: `pnpm run eval:scorecard`
Expected: the one-line breakdown; `evals/golden/scorecard.gate.json` written.

Run: `pnpm check`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add promptfooconfig.yaml src/evals/eval-scorecard.ts src/evals/eval-scorecard.test.ts package.json
git commit -m "feat(evals): promptfoo gate config + eval:gate + eval:scorecard diagnostic"
```

---

## Task 7: Staleness guard — `capture-meta.ts` + `pnpm check` vitest

**Files:**

- Create: `src/evals/capture-meta.ts`, `src/evals/capture-staleness.test.ts`
- Modify: `src/evals/eval-delta.ts` (re-enable `writeCaptureMeta`)

- [ ] **Step 1: Write the failing test for the hashers**

Create `src/evals/capture-staleness.test.ts`:

```ts
import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  captureMetaPath,
  goldenHash,
  pipelineHash,
  readCaptureMeta,
} from './capture-meta'

describe('capture-meta hashers', () => {
  it('produce stable 64-char hex digests', () => {
    expect(goldenHash()).toMatch(/^[0-9a-f]{64}$/)
    expect(pipelineHash()).toMatch(/^[0-9a-f]{64}$/)
  })
})

// The staleness GATE: the committed capture's recorded hashes must match the
// working tree. A pipeline-source or golden-data edit without a refresh fails
// here, in `pnpm check`, with a pointer to the refresh workflow.
describe('frozen capture is not stale', () => {
  it('committed capture-meta.json matches the current golden + pipeline hashes', () => {
    if (!existsSync(captureMetaPath())) {
      // Before the first real capture (Task 10) there is no meta to check.
      return
    }
    const meta = readCaptureMeta()
    expect(
      meta.goldenHash,
      'golden data changed — run eval-refresh and recommit the capture',
    ).toBe(goldenHash())
    expect(
      meta.pipelineHash,
      'pipeline code changed — run eval-refresh and recommit the capture',
    ).toBe(pipelineHash())
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/evals/capture-staleness.test.ts`
Expected: FAIL — `Cannot find module './capture-meta'`.

- [ ] **Step 3: Implement `capture-meta.ts`**

Create `src/evals/capture-meta.ts`:

```ts
// src/evals/capture-meta.ts
// Staleness fingerprints for the frozen capture. goldenHash covers the golden +
// no-answer data; pipelineHash covers src/retrieval/**/*.ts (excl. tests) — the
// EXACT call graph eval:delta runs to produce the capture (src/server is NOT in
// it, so it is excluded). scorer-version is deliberately NOT hashed: scorers run
// live at gate time. See spec §7.
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { join } from 'node:path'

export type GateCaptureMeta = {
  goldenHash: string
  pipelineHash: string
  capturedAtSha: string
  capturedAt: string
}

export const captureMetaPath = () =>
  join(process.cwd(), 'evals', 'golden', 'capture-meta.json')

/** Recursively list .ts files under a dir, sorted, excluding *.test.ts. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f) => join(dir, f))
    .sort()
}

/** sha256 over the sorted (path, content) pairs of a file list. */
function hashFiles(files: string[]): string {
  const h = createHash('sha256')
  for (const f of files) {
    h.update(f)
    h.update('\0')
    h.update(readFileSync(f))
    h.update('\0')
  }
  return h.digest('hex')
}

export function goldenHash(): string {
  const dir = join(process.cwd(), 'evals', 'golden')
  return hashFiles([join(dir, 'golden.json'), join(dir, 'no-answer.json')])
}

export function pipelineHash(): string {
  return hashFiles(sourceFiles(join(process.cwd(), 'src', 'retrieval')))
}

export function readCaptureMeta(path = captureMetaPath()): GateCaptureMeta {
  return JSON.parse(readFileSync(path, 'utf8')) as GateCaptureMeta
}

/** Stamp the capture meta. `new Date()`/git are fine here — this is a Node CLI,
 *  not a replay-sensitive workflow script. */
export function writeCaptureMeta(path = captureMetaPath()): GateCaptureMeta {
  const sha = execSync('git rev-parse --short HEAD').toString().trim()
  const meta: GateCaptureMeta = {
    goldenHash: goldenHash(),
    pipelineHash: pipelineHash(),
    capturedAtSha: sha,
    capturedAt: new Date().toISOString(),
  }
  writeFileSync(path, JSON.stringify(meta, null, 2) + '\n')
  return meta
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/evals/capture-staleness.test.ts`
Expected: PASS (the hashers produce digests; the staleness check no-ops because `capture-meta.json` does not exist yet).

- [ ] **Step 5: Re-enable `writeCaptureMeta` in `eval-delta.ts`**

Uncomment the `writeCaptureMeta` import and the `writeCaptureMeta()` call deferred in Task 4 Step 5.

- [ ] **Step 6: Verify the gate and commit**

Run: `pnpm check`
Expected: PASS.

```bash
git add src/evals/capture-meta.ts src/evals/capture-staleness.test.ts src/evals/eval-delta.ts
git commit -m "feat(evals): staleness guard — golden + pipeline hashes in capture-meta.json"
```

---

## Task 8: CI — `evals` gate job + diagnostic + `eval-refresh.yml`

**Files:**

- Modify: `.github/workflows/ci.yml`
- Create: `.github/workflows/eval-refresh.yml`

- [ ] **Step 1: Add the `evals` job to `ci.yml`**

In `.github/workflows/ci.yml`, after the `checks` job (keep `checks` unchanged), add a second job under `jobs:`:

```yaml
evals:
  # The golden-set quality gate: replay the frozen capture through Promptfoo
  # and fail the PR below the regression floor. Deterministic + secret-free
  # (replay provider + FakeJudge), so it runs on fork PRs too — only the
  # cosmetic PR comment needs write perms.
  runs-on: ubuntu-24.04
  permissions:
    contents: read
    pull-requests: write
  concurrency:
    group: ci-evals-${{ github.ref }}
    cancel-in-progress: true
  steps:
    - uses: actions/checkout@df4cb1c069e1874edd31b4311f1884172cec0e10 # v6.0.3
    - name: Install pnpm
      uses: pnpm/action-setup@0e279bb959325dab635dd2c09392533439d90093 # v6.0.8
    - name: Use Node.js 24
      uses: actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0
      with:
        node-version: 24.16.0
        cache: pnpm
    - name: Install dependencies
      run: pnpm install --frozen-lockfile
    - name: Promptfoo gate
      uses: promptfoo/promptfoo-action@<PIN_SHA> # v1 — pin to a SHA per the repo's CI policy
      with:
        config: promptfooconfig.yaml
        github-token: ${{ secrets.GITHUB_TOKEN }}
        fail-on-threshold: ${{ vars.EVAL_GATE_FLOOR }} # the regression floor (repo variable)
        force-run: true
        no-share: true
    - name: Diagnostic scorecard (layered)
      if: ${{ !cancelled() }}
      run: pnpm run eval:scorecard
    - name: Upload scorecard artifact
      if: ${{ !cancelled() }}
      uses: actions/upload-artifact@<PIN_SHA> # v4 — pin per repo policy
      with:
        name: golden-scorecard
        path: evals/golden/scorecard.gate.json
```

Notes for the executor:

- Replace `<PIN_SHA>` with full-length commit SHAs (the repo pins actions to SHAs with a version comment — match `ci.yml`'s style; resolve via `gh api repos/promptfoo/promptfoo-action/commits/v1` etc.).
- `vars.EVAL_GATE_FLOOR` is a GitHub repo **variable** seeded from the measured pass rate `P%` (Task 6 Step 3) minus a small margin. Set it: `gh variable set EVAL_GATE_FLOOR --body "<floor>"`. Until set, the action treats it as empty (no threshold) — set it in Task 10.

- [ ] **Step 2: Create the refresh workflow**

Create `.github/workflows/eval-refresh.yml`:

```yaml
name: Eval refresh

# Regenerates the frozen capture + the headline naive→full delta from the REAL
# pipeline. Manual (and optionally scheduled). Carries Cloudflare secrets; this
# is the only workflow that runs real LLMs. Commits refreshed artifacts.
on:
  workflow_dispatch: {}
  # schedule:  # enable once the numbers stabilize
  #   - cron: '0 6 * * 1'  # Mondays 06:00 UTC

permissions:
  contents: write

jobs:
  refresh:
    runs-on: ubuntu-24.04
    services:
      postgres:
        image: pgvector/pgvector:pg17
        env:
          POSTGRES_HOST_AUTH_METHOD: trust
        ports:
          - 5544:5432
        options: >-
          --health-cmd "pg_isready -U postgres" --health-interval 2s
          --health-timeout 5s --health-retries 15
    env:
      DATABASE_URL: postgres://postgres:postgres@127.0.0.1:5544/postgres
      CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
      CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    steps:
      - uses: actions/checkout@df4cb1c069e1874edd31b4311f1884172cec0e10 # v6.0.3
      - name: Install pnpm
        uses: pnpm/action-setup@0e279bb959325dab635dd2c09392533439d90093 # v6.0.8
      - name: Use Node.js 24
        uses: actions/setup-node@48b55a011bda9f5d6aeb4c2d9c7362e8dae4041e # v6.4.0
        with:
          node-version: 24.16.0
          cache: pnpm
      - name: Install dependencies
        run: pnpm install --frozen-lockfile
      - name: Migrate + index full + naive (real embedder)
        run: |
          pnpm run db:migrate
          pnpm run index:corpus
          pnpm run index:corpus:naive
      - name: Capture + score full & naive (real pipeline)
        run: pnpm run eval:delta
      - name: Commit refreshed artifacts
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          git add evals/golden/outputs.ndjson evals/golden/outputs.naive.ndjson \
            evals/golden/scorecard.json evals/golden/scorecard.naive.json \
            evals/golden/delta.json evals/golden/capture-meta.json
          git commit -m "chore(evals): refresh frozen capture + naive→full delta" || echo "no changes"
          git push
```

- [ ] **Step 3: Validate the YAML**

Run: `grep -q 'pnpm run eval:delta' .github/workflows/eval-refresh.yml && grep -q 'promptfoo/promptfoo-action' .github/workflows/ci.yml && echo OK`
Expected: `OK` (basic presence check; full workflow validation happens on the first run).

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/ci.yml .github/workflows/eval-refresh.yml
git commit -m "ci(evals): promptfoo gate job + diagnostic + secrets-bearing refresh workflow"
```

---

## Task 9: Docs + DECISIONS + CLAUDE.md

**Files:**

- Modify: `README.md`, `docs/evals.md`, `DECISIONS.md`, `CLAUDE.md`

- [ ] **Step 1: README — check the roadmap box + document the gate**

In `README.md`, change the roadmap line:

```md
- [ ] Promptfoo CI gate (before/after delta on this corpus)
```

to:

```md
- [x] Promptfoo CI gate (before/after delta on this corpus)
```

Add, in the "Continuous integration" section, after the `checks` bullet:

```md
- **`evals`** — replays the committed golden-set capture through Promptfoo (`promptfooconfig.yaml`), scoring each item with the `src/evals/score.ts` scorers as custom assertions, and **fails the PR below the regression floor** (`EVAL_GATE_FLOOR`). Deterministic and secret-free (replay provider + `FakeJudge`), so it runs on fork PRs too. A diagnostic step posts the layered `retrieval`/`generation`/`refusal` scorecard to the job summary. The headline **naive→full delta** and the capture itself are refreshed by the manual **`eval-refresh`** workflow (real pipeline, Cloudflare secrets).
```

Add a "Gate floor vs. target" note under the eval-harness section:

```md
The CI gate is a **regression floor**, not a quality target — three numbers, kept distinct: `gateFloor` (the CI cutoff, `EVAL_GATE_FLOOR`), `current` (the measured pass rate at the last capture), and `target` (the aspirational goal we ratchet toward). The floor only ever moves up as the pipeline improves; it is never set to the target and "hoped into."
```

- [ ] **Step 2: docs/evals.md — gate mechanics**

In `docs/evals.md`, replace the "## CI gate" section body with:

```md
A GitHub Action (`evals` job) runs the golden set on every PR and **blocks merges below the regression floor.** The pipeline wires into Promptfoo as a **replay provider** over a committed capture, and the faithfulness + citation-span scorers (`src/evals/score.ts`) are **custom JS assertions** — the same pure functions `scoreGoldenSet` aggregates, so the gate and the scorecard never disagree. The gate is deterministic and secret-free (frozen capture + `FakeJudge`); a separate `eval-refresh` workflow re-runs the real pipeline (Cloudflare secrets) to refresh the capture and recompute the **measured naive→full delta** — the headline number. A staleness guard in `pnpm check` fails if the capture drifts from the golden data or the `src/retrieval` source that produced it. Per-metric _visibility_ is on now (assertion `metric:` tags + the layered diagnostic scorecard); per-metric _hard floors_ are deferred future work.
```

- [ ] **Step 3: DECISIONS.md — status note under D5/D14**

In `DECISIONS.md`, append to D5's running status notes:

```md
**Promptfoo gate + naive→full delta landed (2026-06-13).** Approach A (shared scorers): the per-item `score.ts` scorers are the single truth; `scoreGoldenSet` (via `eval:delta`) measures, thin Promptfoo JS assertions gate. The gate is a **frozen-capture replay** (deterministic, fork-safe, no secrets) — a conscious narrowing of D14's "pipeline as a custom provider": the real pipeline runs in `eval:delta`, and a live Promptfoo provider is deferred (YAGNI). The **naive baseline** re-embeds body-only text under a `<model>-body` embedder id in the same `embeddings` table (no migration), dense-only retrieve, same generate+refuse guard, isolating the retrieval-stack lift. CI threshold is a **regression floor** (`EVAL_GATE_FLOOR`), seeded from the measured pass rate (D5: not guessed), kept distinct from `current`/`target`. Staleness is guarded by hashing the golden data + the `src/retrieval` source (NOT scorer-version — scorers run live). `FakeJudge` retained; the real Gemini grader and per-metric hard floors stay deferred.
```

- [ ] **Step 4: CLAUDE.md — status line**

In `CLAUDE.md`, update the M3 status sentence to note the gate landed. Append to the M3 paragraph:

```md
**M3's fourth slice has landed (Promptfoo CI gate + before/after delta):** the golden-set scorers are wired into a deterministic, fork-safe Promptfoo gate (`promptfooconfig.yaml`, `src/evals/promptfoo/` — replay provider + per-item scorer assertions, `eval:gate`) that replays a committed capture and fails below the `EVAL_GATE_FLOOR` regression floor; `eval:delta` captures full + a true-naive baseline (body-only embeddings under a `<model>-body` id, dense-only, same guard) and writes the measured `delta.json` headline; an `eval:scorecard` diagnostic posts the layered card; a `pnpm check` staleness guard hashes the golden data + `src/retrieval` source; and a secrets-bearing `eval-refresh` workflow regenerates the real capture. `FakeJudge` is retained (Gemini deferred); per-metric hard floors deferred.
```

- [ ] **Step 5: Verify and commit**

Run: `pnpm check`
Expected: PASS (oxfmt formats the Markdown).

```bash
git add README.md docs/evals.md DECISIONS.md CLAUDE.md
git commit -m "docs(m3): record the Promptfoo gate + naive→full delta slice"
```

---

## Task 10: Seed the real capture + gate floor (creds-gated)

**Why last + separate:** the committed _headline_ capture must come from the real pipeline, not the fake adapters. This is the only step needing Cloudflare creds; in a creds-less session, stop after Step 1 and hand Steps 2–4 to a maintainer (or run `eval-refresh` from the Actions tab).

- [ ] **Step 1: Commit the offline (fake) capture as a temporary placeholder**

So the gate + staleness guard are exercised end-to-end before real creds exist:

```bash
FAKE_AI=1 EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake pnpm run eval:delta
pnpm run eval:gate   # note the offline pass rate
git add evals/golden/outputs.ndjson evals/golden/outputs.naive.ndjson \
  evals/golden/scorecard.json evals/golden/scorecard.naive.json \
  evals/golden/delta.json evals/golden/capture-meta.json
git commit -m "chore(evals): seed gate capture (offline/fake — placeholder for real refresh)"
```

- [ ] **Step 2: Refresh against the real pipeline (creds required)**

Either run the `eval-refresh` workflow from the GitHub Actions tab, or locally with creds:

```bash
export CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=...
pnpm run db:up && pnpm run db:migrate && pnpm run index:corpus && pnpm run index:corpus:naive
pnpm run eval:delta
```

Expected: `evals/golden/*` regenerated from real Workers AI outputs; `capture-meta.json` stamped with the current commit.

- [ ] **Step 3: Seed the gate floor from the real measured pass rate**

```bash
pnpm run eval:gate          # read the overall pass rate P%
gh variable set EVAL_GATE_FLOOR --body "<floor = P − margin>"
```

Record `current = P%` and a chosen `target` in the README "Gate floor vs. target" note (Task 9 Step 1).

- [ ] **Step 4: Commit the real capture**

```bash
git add evals/golden/outputs.ndjson evals/golden/outputs.naive.ndjson \
  evals/golden/scorecard.json evals/golden/scorecard.naive.json \
  evals/golden/delta.json evals/golden/capture-meta.json README.md
git commit -m "chore(evals): real golden-set capture + measured naive→full delta"
```

- [ ] **Step 5: Final verification**

Run: `pnpm check && pnpm run eval:gate`
Expected: `pnpm check` PASS (staleness guard green — committed hashes match the tree); `eval:gate` PASS (pass rate ≥ floor).

---

## Notes / deviations from the spec

- **The gate triad lives split:** `gateFloor` is a GitHub repo variable (`EVAL_GATE_FLOOR`) + README note; `current`/`target` are README/docs prose. `delta.json` holds the measured scorecards + per-metric delta (what `eval:delta` can compute deterministically) — the pass-rate `current` comes from a Promptfoo run, not `scoreGoldenSet`, so it is recorded in the README rather than `delta.json`. This satisfies the spec's three-number requirement without putting a Promptfoo-derived number inside a `scoreGoldenSet` artifact.
- **`route` on naive outputs** is a provenance marker (`signals: ['naive-baseline']`); `scoreGoldenSet` ignores `route`.
- **If Task 1 chose the JS-shim fallback**, the `provider.ts` / `assert-entry.ts` / `tests.ts` files become `.js` wrappers that register `tsx/esm` then re-export the `.ts` implementations; everything else is unchanged.

```

```

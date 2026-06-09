# M1 Hybrid Retrieve + Rerank Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Compose the embed-index store's two read primitives (`denseSearch` / `sparseSearch`) into one ranked, reranked, cited candidate list — the cheap-path `retrieve()` plus a `retrieve:query` CLI.

**Architecture:** A new `Reranker` abstraction (`FakeReranker` for cred-free CI + `WorkersAiReranker` for `@cf/baai/bge-reranker-base`) mirrors the existing `Embedder`. A pure `reciprocalRankFusion()` fuses the dense + sparse `SearchHit[]` lists on rank. `retrieve()` wires them together (embed query → dense+sparse concurrent → RRF → rerank top-N → final-K). All k-values live in one `DEFER:D5` params file. No agentic loop, citations, or refuse guard — those are later slices.

**Tech Stack:** TypeScript (ESM, `#/*` subpath imports), `pg` + pgvector (existing store), Vitest (+ `@testcontainers/postgresql` for integration), `tsx` for CLIs, Oxlint/Oxfmt gate. New deps: none (`fetch` for REST, like the embedder).

**Spec:** [docs/superpowers/specs/2026-06-08-m1-hybrid-retrieve-rerank-design.md](../specs/2026-06-08-m1-hybrid-retrieve-rerank-design.md)

---

## File Structure

```text
src/retrieval/
  reranker/                   # NEW — sibling capability to embedder/
    types.ts                  #   Reranker interface + RerankResult
    fake.ts                   #   FakeReranker (deterministic token-overlap; CI)
    fake.test.ts
    workers-ai.ts             #   WorkersAiReranker (@cf/baai/bge-reranker-base) + parseRerank
    workers-ai.test.ts
  retrieve/                   # NEW — the hybrid composition
    rrf.ts                    #   reciprocalRankFusion() (pure) + ArmName/RankedArm/FusedCandidate/FusedHit
    rrf.test.ts
    params.ts                 #   RetrieveParams + DEFAULT_PARAMS (DEFER:D5)
    retrieve.ts               #   retrieve() composition + RetrieveDeps
    retrieve.test.ts          #   integration (Testcontainers, FakeEmbedder + FakeReranker)
  providers.ts                # NEW — selectEmbedder() + selectReranker() (CLI env glue; NOT in public surface)
  providers.test.ts
  retrieve-query.ts           # NEW — the retrieve:query CLI + formatHit()
  retrieve-query.test.ts
  index-corpus.ts             # MODIFY — use the extracted selectEmbedder() from providers.ts
  index.ts                    # MODIFY — add reranker + retrieve exports to the public surface
package.json                  # MODIFY — add the "retrieve:query" script
README.md / CLAUDE.md / docs/architecture.md  # MODIFY — record the landed slice
```

**Conventions to follow (verified against the existing code):**

- Type-only imports use a separate `import type { … }` statement (e.g. `index-corpus.ts` imports value + type from `#/shared` as two lines). Oxlint enforces this; mirror it.
- REST clients use `fetch` (no SDK), a tolerant `parse*` function for both Cloudflare response shapes, and throw on non-OK with `${status} ${body}`. Mirror `embedder/workers-ai.ts` exactly.
- Intra-domain imports are relative (`./store/...`, `../embedder/types`). The `no-restricted-imports` rule only blocks cross-domain deep imports (`#/retrieval/...`), never relative ones.
- One commit per task. Conventional-commit subjects (`feat(retrieval): …`).
- Run a single test file with `pnpm exec vitest run <path>`. Integration suites need Colima/Docker running locally.

---

### Task 1: `Reranker` interface + `FakeReranker`

**Files:**

- Create: `src/retrieval/reranker/types.ts`
- Create: `src/retrieval/reranker/fake.ts`
- Test: `src/retrieval/reranker/fake.test.ts`

- [ ] **Step 1: Write the interface (no test — type-only; the fake's test exercises it)**

`src/retrieval/reranker/types.ts`:

```ts
/** One reranked input, identified by its position in the documents array. */
export type RerankResult = { index: number; score: number }

export interface Reranker {
  /** Stable id for the reranker span / debug output (e.g. '@cf/baai/bge-reranker-base'). */
  readonly id: string
  /**
   * Score `documents` for relevance to `query`, returning results sorted by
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

- [ ] **Step 2: Write the failing test**

`src/retrieval/reranker/fake.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { FakeReranker } from './fake'

describe('FakeReranker', () => {
  const r = new FakeReranker()

  it('ranks the document with the most query-term overlap first', async () => {
    const out = await r.rerank('prompt fair settlement', [
      'a complete claim file', // 0 overlap
      'prompt fair and equitable settlement', // 3 overlap
      'a prompt response', // 1 overlap
    ])
    expect(out.map((o) => o.index)).toEqual([1, 2, 0])
    expect(out[0].score).toBe(3)
  })

  it('is deterministic — identical inputs give identical order', async () => {
    const docs = [
      'settlement of the claim',
      'denial of a claim',
      'prompt settlement',
    ]
    const a = await r.rerank('prompt settlement', docs)
    const b = await r.rerank('prompt settlement', docs)
    expect(a).toEqual(b)
  })

  it('breaks ties by input index (stable)', async () => {
    const out = await r.rerank('claim', ['the claim', 'a claim'])
    expect(out.map((o) => o.score)).toEqual([1, 1])
    expect(out.map((o) => o.index)).toEqual([0, 1])
  })

  it('caps results at topN', async () => {
    const out = await r.rerank('claim', ['claim a', 'claim b', 'claim c'], 2)
    expect(out).toHaveLength(2)
  })

  it('exposes a stable id', () => {
    expect(r.id).toBe('fake-reranker')
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/reranker/fake.test.ts`
Expected: FAIL — cannot resolve `./fake` (module not found).

- [ ] **Step 4: Write the minimal implementation**

`src/retrieval/reranker/fake.ts`:

```ts
import type { Reranker, RerankResult } from './types'

function tokenize(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? [])
}

/**
 * Deterministic, credential-free reranker for CI/tests. Scores each document
 * by unique-token overlap with the query — NOT semantic, but it genuinely
 * reorders, so a test can prove rerank changed the order. The cred-free
 * analog of FakeEmbedder.
 */
export class FakeReranker implements Reranker {
  readonly id = 'fake-reranker'

  async rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    const q = tokenize(query)
    const scored = documents.map((doc, index) => {
      const d = tokenize(doc)
      let overlap = 0
      for (const t of q) if (d.has(t)) overlap++
      return { index, score: overlap }
    })
    scored.sort((a, b) => b.score - a.score || a.index - b.index)
    return topN === undefined ? scored : scored.slice(0, topN)
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/reranker/fake.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add src/retrieval/reranker/types.ts src/retrieval/reranker/fake.ts src/retrieval/reranker/fake.test.ts
git commit -m "feat(retrieval): add the Reranker interface + FakeReranker"
```

---

### Task 2: `WorkersAiReranker` + `parseRerank`

**Files:**

- Create: `src/retrieval/reranker/workers-ai.ts`
- Test: `src/retrieval/reranker/workers-ai.test.ts`

Wire format (pinned via find-docs against current Cloudflare docs): `POST /accounts/{id}/ai/run/@cf/baai/bge-reranker-base` with body `{ query, contexts: [{ text }], top_k? }` → `{ response: [{ id, score }] }` (`id` = index into `contexts`, sorted desc by score). The `ai/run` envelope wraps it as `result.response`, so `parseRerank` tolerates both — exactly like `parseEmbeddings`.

- [ ] **Step 1: Write the failing test**

`src/retrieval/reranker/workers-ai.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkersAiReranker, parseRerank } from './workers-ai'

describe('parseRerank', () => {
  it('reads the wrapped REST shape: result.response', () => {
    const out = parseRerank({
      result: {
        response: [
          { id: 1, score: 0.95 },
          { id: 0, score: 0.88 },
        ],
      },
    })
    expect(out).toEqual([
      { index: 1, score: 0.95 },
      { index: 0, score: 0.88 },
    ])
  })

  it('reads the bare shape: response', () => {
    const out = parseRerank({ response: [{ id: 0, score: 0.5 }] })
    expect(out).toEqual([{ index: 0, score: 0.5 }])
  })

  it('throws when no results are present', () => {
    expect(() => parseRerank({})).toThrow(/no results/i)
  })
})

describe('WorkersAiReranker', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('POSTs query + contexts and maps ids back to indices', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        result: {
          response: [
            { id: 1, score: 0.9 },
            { id: 0, score: 0.1 },
          ],
        },
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const r = new WorkersAiReranker({ accountId: 'acct', apiToken: 'tok' })
    const out = await r.rerank('q', ['doc a', 'doc b'], 2)

    expect(out).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.1 },
    ])
    expect(r.id).toBe('@cf/baai/bge-reranker-base')
    const call = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit & { headers: Record<string, string>; body: string },
    ]
    const [url, init] = call
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/baai/bge-reranker-base',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).toEqual({
      query: 'q',
      contexts: [{ text: 'doc a' }, { text: 'doc b' }],
      top_k: 2,
    })
  })

  it('omits top_k when not given', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ response: [{ id: 0, score: 1 }] }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiReranker({ accountId: 'acct', apiToken: 'tok' })
    await r.rerank('q', ['only doc'])
    const call = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ]
    expect(JSON.parse(call[1].body)).toEqual({
      query: 'q',
      contexts: [{ text: 'only doc' }],
    })
  })

  it('throws on a non-OK response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 401, text: async () => 'nope' })),
    )
    const r = new WorkersAiReranker({ accountId: 'acct', apiToken: 'tok' })
    await expect(r.rerank('q', ['d'])).rejects.toThrow(/401/)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/reranker/workers-ai.test.ts`
Expected: FAIL — cannot resolve `./workers-ai`.

- [ ] **Step 3: Write the minimal implementation**

`src/retrieval/reranker/workers-ai.ts`:

```ts
import type { Reranker, RerankResult } from './types'

type RankItem = { id: number; score: number }
export type WorkersAiRerankResponse = {
  result?: { response: RankItem[] }
  response?: RankItem[]
}

export type WorkersAiRerankConfig = {
  accountId: string
  apiToken: string
  model?: string
}

/** Tolerates both the wrapped (result.response) and bare (response) shapes. */
export function parseRerank(json: WorkersAiRerankResponse): RerankResult[] {
  const response = json.result?.response ?? json.response
  if (!response) throw new Error('Workers AI rerank response had no results')
  return response.map((r) => ({ index: r.id, score: r.score }))
}

export class WorkersAiReranker implements Reranker {
  readonly id: string
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiRerankConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/baai/bge-reranker-base'
    this.id = this.model
  }

  async rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const body: {
      query: string
      contexts: { text: string }[]
      top_k?: number
    } = {
      query,
      contexts: documents.map((text) => ({ text })),
    }
    if (topN !== undefined) body.top_k = topN
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI rerank failed: ${res.status} ${await res.text()}`,
      )
    }
    return parseRerank((await res.json()) as WorkersAiRerankResponse)
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/reranker/workers-ai.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/reranker/workers-ai.ts src/retrieval/reranker/workers-ai.test.ts
git commit -m "feat(retrieval): add WorkersAiReranker (@cf/baai/bge-reranker-base) + parseRerank"
```

---

### Task 3: RRF fusion (pure)

**Files:**

- Create: `src/retrieval/retrieve/rrf.ts`
- Test: `src/retrieval/retrieve/rrf.test.ts`

- [ ] **Step 1: Write the failing test**

`src/retrieval/retrieve/rrf.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import type { RetrievedChunk, SearchHit } from '../store/types'
import { reciprocalRankFusion } from './rrf'

function chunk(id: string): RetrievedChunk {
  return {
    chunkId: id,
    corpus: 'ca',
    instrument: 'Ins. Code',
    section: '790.03',
    subsectionPath: ['a'],
    citation: `Cal. Ins. Code § 790.03 (${id})`,
    heading: null,
    contextPrefix: '',
    body: `body ${id}`,
    charCount: 6,
    source: {
      url: 'https://x.test',
      retrievedDate: '2026-06-06',
      instrument: 'Ins. Code',
      sectionLabel: '§ 790.03',
      sourceDocVersion: '1',
    },
  }
}
const hit = (id: string, rank: number): SearchHit => ({
  chunk: chunk(id),
  rank,
  score: 1 / rank,
})

describe('reciprocalRankFusion', () => {
  it('ranks a chunk found by both arms above chunks found by one', () => {
    const dense = [hit('A', 1), hit('B', 2)]
    const sparse = [hit('B', 1), hit('C', 2)]
    const fused = reciprocalRankFusion(
      [
        { name: 'dense', hits: dense },
        { name: 'sparse', hits: sparse },
      ],
      60,
    )
    expect(fused.map((f) => f.chunk.chunkId)).toEqual(['B', 'A', 'C'])
    expect(fused[0].arms).toEqual(['dense', 'sparse'])
    expect(fused.map((f) => f.rank)).toEqual([1, 2, 3])
  })

  it('computes score as the sum of 1/(rrfK + rank) across arms', () => {
    const fused = reciprocalRankFusion(
      [
        { name: 'dense', hits: [hit('A', 1)] },
        { name: 'sparse', hits: [hit('A', 2)] },
      ],
      60,
    )
    expect(fused[0].rrfScore).toBeCloseTo(1 / 61 + 1 / 62, 10)
    expect(fused[0].arms).toEqual(['dense', 'sparse'])
  })

  it('keeps a chunk that appears in only one arm', () => {
    const fused = reciprocalRankFusion(
      [
        { name: 'dense', hits: [hit('A', 1)] },
        { name: 'sparse', hits: [] },
      ],
      60,
    )
    expect(fused).toHaveLength(1)
    expect(fused[0].arms).toEqual(['dense'])
  })

  it('breaks score ties deterministically by chunkId', () => {
    const fused = reciprocalRankFusion(
      [
        { name: 'dense', hits: [hit('B', 1)] },
        { name: 'sparse', hits: [hit('A', 1)] },
      ],
      60,
    )
    expect(fused.map((f) => f.chunk.chunkId)).toEqual(['A', 'B'])
  })

  it('honors rrfK: a smaller k sharpens the top-rank advantage', () => {
    const fused = reciprocalRankFusion(
      [{ name: 'dense', hits: [hit('A', 1), hit('B', 2)] }],
      1,
    )
    expect(fused[0].rrfScore).toBeCloseTo(1 / 2, 10) // 1/(1+1)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/retrieve/rrf.test.ts`
Expected: FAIL — cannot resolve `./rrf`.

- [ ] **Step 3: Write the minimal implementation**

`src/retrieval/retrieve/rrf.ts`:

```ts
import type { RetrievedChunk, SearchHit } from '../store/types'

export type ArmName = 'dense' | 'sparse'

/** One retrieval arm's ranked hits, labeled so fusion can record provenance. */
export type RankedArm = { name: ArmName; hits: SearchHit[] }

/** RRF output — pre-rerank. */
export type FusedCandidate = {
  chunk: RetrievedChunk
  rank: number
  rrfScore: number
  arms: ArmName[]
}

/** retrieve() output — post-rerank. */
export type FusedHit = Omit<FusedCandidate, 'rank'> & {
  rank: number
  rerankScore: number
}

/**
 * Reciprocal Rank Fusion. Fuses each arm's hits on RANK (not raw score —
 * cosine and ts_rank are not cross-comparable): score = Σ 1/(rrfK + rank).
 * Dedupes by chunkId, records which arms surfaced each chunk, sorts desc.
 */
export function reciprocalRankFusion(
  arms: RankedArm[],
  rrfK: number,
): FusedCandidate[] {
  const acc = new Map<
    string,
    { chunk: RetrievedChunk; rrfScore: number; arms: ArmName[] }
  >()
  for (const arm of arms) {
    for (const hit of arm.hits) {
      const id = hit.chunk.chunkId
      const cur = acc.get(id)
      const contribution = 1 / (rrfK + hit.rank)
      if (cur) {
        cur.rrfScore += contribution
        if (!cur.arms.includes(arm.name)) cur.arms.push(arm.name)
      } else {
        acc.set(id, {
          chunk: hit.chunk,
          rrfScore: contribution,
          arms: [arm.name],
        })
      }
    }
  }
  return [...acc.values()]
    .sort(
      (a, b) =>
        b.rrfScore - a.rrfScore ||
        a.chunk.chunkId.localeCompare(b.chunk.chunkId),
    )
    .map((e, i) => ({
      chunk: e.chunk,
      rank: i + 1,
      rrfScore: e.rrfScore,
      arms: e.arms,
    }))
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/retrieve/rrf.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/retrieve/rrf.ts src/retrieval/retrieve/rrf.test.ts
git commit -m "feat(retrieval): add reciprocalRankFusion (RRF on rank) + fused-hit types"
```

---

### Task 4: `params.ts` + `retrieve()` composition (integration-tested)

**Files:**

- Create: `src/retrieval/retrieve/params.ts`
- Create: `src/retrieval/retrieve/retrieve.ts`
- Test: `src/retrieval/retrieve/retrieve.test.ts` (Testcontainers — needs Colima/Docker running)

- [ ] **Step 1: Write the params file**

`src/retrieval/retrieve/params.ts`:

```ts
/**
 * Retrieval tuning knobs. DEFER:D5 — set from error-analysis on the CA corpus
 * (D5), not guessed up front. The values below are defensible placeholders,
 * like the embed slice's provisional vector(1024). One file = one tuning site.
 */
export type RetrieveParams = {
  denseK: number // candidates pulled from the dense arm
  sparseK: number // candidates pulled from the sparse arm
  rrfK: number // RRF rank-discount constant (conventional default 60)
  rerankTopN: number // fused candidates fed to the reranker (cap)
  finalK: number // hits returned to the caller
}

export const DEFAULT_PARAMS: RetrieveParams = {
  denseK: 20,
  sparseK: 20,
  rrfK: 60,
  rerankTopN: 20,
  finalK: 8,
}
```

- [ ] **Step 2: Write the failing integration test**

`src/retrieval/retrieve/retrieve.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import type { TestDb } from '../store/testdb'
import { startTestDb } from '../store/testdb'
import { denseSearch, sparseSearch, upsertChunks } from '../store/chunk-store'
import { FakeEmbedder } from '../embedder/fake'
import { FakeReranker } from '../reranker/fake'
import type { Reranker, RerankResult } from '../reranker/types'
import { reciprocalRankFusion } from './rrf'
import { retrieve } from './retrieve'

function chunkFixture(sub: string, body: string): Chunk {
  return {
    id: `inscode-790.03-${sub}`,
    anchor: {
      path: {
        jurisdiction: 'CA',
        instrument: 'Ins. Code',
        section: '790.03',
        subsectionPath: [sub],
      },
      citation: `Cal. Ins. Code § 790.03(${sub})`,
    },
    contextPrefix: `Cal. Ins. Code § 790.03; subsection (${sub}):`,
    segments: [
      {
        citation: `Cal. Ins. Code § 790.03(${sub})`,
        role: 'anchor',
        text: body,
      },
    ],
    text: body,
    embeddingInput: `Cal. Ins. Code § 790.03; subsection (${sub}):\n${body}`,
    charCount: body.length,
    source: {
      url: 'https://example.test/790.03',
      retrievedDate: '2026-06-06',
      instrument: 'Ins. Code',
      sectionLabel: '§ 790.03',
      sourceDocVersion: '1',
    },
  }
}

// A reranker that reverses candidate order — makes "retrieve applied the
// reranker, not raw RRF" a deterministic assertion, independent of the
// FakeEmbedder's hash-noise dense order.
const reverseReranker: Reranker = {
  id: 'reverse',
  async rerank(_query, documents, topN): Promise<RerankResult[]> {
    const scored = documents.map((_, index) => ({ index, score: index }))
    scored.sort((a, b) => b.score - a.score)
    return topN === undefined ? scored : scored.slice(0, topN)
  },
}

describe('retrieve (integration)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = [
    chunkFixture(
      'a',
      'The insurer shall acknowledge receipt of the communication.',
    ),
    chunkFixture('b', 'The insurer shall accept or deny the claim in writing.'),
    chunkFixture(
      'c',
      'The insurer shall effectuate prompt fair and equitable settlement of the claim.',
    ),
    chunkFixture('d', 'The insurer shall maintain a complete claim file.'),
    chunkFixture(
      'e',
      'The insurer shall provide forms necessary to present a claim.',
    ),
  ]

  beforeAll(async () => {
    db = await startTestDb()
    const vectors = await embedder.embed(
      chunks.map((c) => c.embeddingInput),
      'document',
    )
    await upsertChunks(db.pool, chunks, {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('hybrid: surfaces a chunk the dense arm misses (found via sparse)', async () => {
    const q = 'claim' // matches b, c, d, e via FTS; dense top-1 covers at most one
    const [qvec] = await embedder.embed([q], 'query')
    const dense = await denseSearch(db.pool, qvec, 1, embedder.id)
    const sparse = await sparseSearch(db.pool, q, 5)
    const denseIds = new Set(dense.map((h) => h.chunk.chunkId))
    const onlyInSparse = sparse.find((h) => !denseIds.has(h.chunk.chunkId))
    expect(onlyInSparse).toBeDefined() // ≥3 sparse hits, only 1 dense → guaranteed

    const results = await retrieve(
      db.pool,
      { embedder, reranker: new FakeReranker() },
      q,
      { denseK: 1, sparseK: 5, rrfK: 60, rerankTopN: 10, finalK: 10 },
    )
    const ids = results.map((r) => r.chunk.chunkId)
    expect(ids).toContain(onlyInSparse!.chunk.chunkId)
    const hit = results.find(
      (r) => r.chunk.chunkId === onlyInSparse!.chunk.chunkId,
    )
    expect(hit!.arms).toContain('sparse')
  })

  it('applies the reranker order (not raw RRF) and caps at finalK', async () => {
    const q = 'claim'
    const params = {
      denseK: 20,
      sparseK: 20,
      rrfK: 60,
      rerankTopN: 20,
      finalK: 3,
    }
    const [qvec] = await embedder.embed([q], 'query')
    const dense = await denseSearch(db.pool, qvec, params.denseK, embedder.id)
    const sparse = await sparseSearch(db.pool, q, params.sparseK)
    const fused = reciprocalRankFusion(
      [
        { name: 'dense', hits: dense },
        { name: 'sparse', hits: sparse },
      ],
      params.rrfK,
    )
    const candidates = fused.slice(0, params.rerankTopN)
    const expected = [...candidates]
      .reverse()
      .slice(0, params.finalK)
      .map((c) => c.chunk.chunkId)

    const results = await retrieve(
      db.pool,
      { embedder, reranker: reverseReranker },
      q,
      params,
    )
    expect(results.map((r) => r.chunk.chunkId)).toEqual(expected)
    expect(results).toHaveLength(3)
    expect(results[0].rank).toBe(1)
  })

  it('returns [] when nothing matches either arm', async () => {
    const results = await retrieve(
      db.pool,
      { embedder, reranker: new FakeReranker() },
      'zzzznonexistentterm',
      { denseK: 0, sparseK: 5, rrfK: 60, rerankTopN: 10, finalK: 5 },
    )
    expect(results).toEqual([])
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/retrieve/retrieve.test.ts`
Expected: FAIL — cannot resolve `./retrieve`. (Ensure Colima/Docker is running, or the container fails to start instead.)

- [ ] **Step 4: Write the minimal implementation**

`src/retrieval/retrieve/retrieve.ts`:

```ts
import type { Pool } from 'pg'
import type { Embedder } from '../embedder/types'
import type { Reranker } from '../reranker/types'
import { denseSearch, sparseSearch } from '../store/chunk-store'
import { reciprocalRankFusion } from './rrf'
import type { FusedHit } from './rrf'
import { DEFAULT_PARAMS } from './params'
import type { RetrieveParams } from './params'

export type RetrieveDeps = { embedder: Embedder; reranker: Reranker }

/**
 * The cheap-path hybrid retrieve (D3 gate — no loop, no query rewrite): embed
 * the query, run the dense + sparse arms concurrently, fuse with RRF, rerank
 * the top candidates, and return the final hits.
 */
export async function retrieve(
  pool: Pool,
  deps: RetrieveDeps,
  query: string,
  params?: Partial<RetrieveParams>,
): Promise<FusedHit[]> {
  const p = { ...DEFAULT_PARAMS, ...params }
  const { embedder, reranker } = deps

  const [dense, sparse] = await Promise.all([
    embedder
      .embed([query], 'query')
      .then(([vec]) => denseSearch(pool, vec, p.denseK, embedder.id)),
    sparseSearch(pool, query, p.sparseK),
  ])

  const fused = reciprocalRankFusion(
    [
      { name: 'dense', hits: dense },
      { name: 'sparse', hits: sparse },
    ],
    p.rrfK,
  )
  if (fused.length === 0) return []

  const candidates = fused.slice(0, p.rerankTopN)
  const docs = candidates.map(
    (c) => `${c.chunk.contextPrefix}\n${c.chunk.body}`,
  )
  const ranked = await reranker.rerank(query, docs, p.finalK)

  return ranked.map((r, i) => {
    const c = candidates[r.index]
    return {
      chunk: c.chunk,
      rank: i + 1,
      rerankScore: r.score,
      rrfScore: c.rrfScore,
      arms: c.arms,
    }
  })
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/retrieve/retrieve.test.ts`
Expected: PASS (3 tests). First run pulls the `pgvector/pgvector:pg17` image — allow time.

- [ ] **Step 6: Commit**

```bash
git add src/retrieval/retrieve/params.ts src/retrieval/retrieve/retrieve.ts src/retrieval/retrieve/retrieve.test.ts
git commit -m "feat(retrieval): add retrieve() — hybrid embed→fuse→rerank composition + DEFER:D5 params"
```

---

### Task 5: Extract `selectEmbedder` + add `selectReranker` (providers.ts)

**Files:**

- Create: `src/retrieval/providers.ts`
- Test: `src/retrieval/providers.test.ts`
- Modify: `src/retrieval/index-corpus.ts` (use the extracted `selectEmbedder`; drop the local copy)

- [ ] **Step 1: Write the failing test**

`src/retrieval/providers.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { selectEmbedder, selectReranker } from './providers'

describe('selectEmbedder / selectReranker', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('returns the fake embedder when EMBEDDER=fake', () => {
    vi.stubEnv('EMBEDDER', 'fake')
    expect(selectEmbedder().id).toBe('fake')
  })

  it('returns the fake reranker when RERANKER=fake', () => {
    vi.stubEnv('RERANKER', 'fake')
    expect(selectReranker().id).toBe('fake-reranker')
  })

  it('builds the Workers AI reranker from CLOUDFLARE_* env', () => {
    vi.stubEnv('RERANKER', '')
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acct')
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'tok')
    expect(selectReranker().id).toBe('@cf/baai/bge-reranker-base')
  })

  it('throws when creds are missing and not fake', () => {
    vi.stubEnv('RERANKER', '')
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '')
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '')
    expect(() => selectReranker()).toThrow(/CLOUDFLARE_ACCOUNT_ID/)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/providers.test.ts`
Expected: FAIL — cannot resolve `./providers`.

- [ ] **Step 3: Write the implementation**

`src/retrieval/providers.ts`:

```ts
import { FakeEmbedder } from './embedder/fake'
import { WorkersAiEmbedder } from './embedder/workers-ai'
import type { Embedder } from './embedder/types'
import { FakeReranker } from './reranker/fake'
import { WorkersAiReranker } from './reranker/workers-ai'
import type { Reranker } from './reranker/types'

/** Fake when EMBEDDER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectEmbedder(): Embedder {
  if (process.env.EMBEDDER === 'fake') return new FakeEmbedder()
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real embeddings, or EMBEDDER=fake.',
    )
  }
  return new WorkersAiEmbedder({ accountId, apiToken })
}

/** Fake when RERANKER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectReranker(): Reranker {
  if (process.env.RERANKER === 'fake') return new FakeReranker()
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real reranking, or RERANKER=fake.',
    )
  }
  return new WorkersAiReranker({ accountId, apiToken })
}
```

- [ ] **Step 4: Refactor `index-corpus.ts` to use the extracted selector**

In `src/retrieval/index-corpus.ts`, remove the now-duplicated embedder imports and the local `selectEmbedder` function, and import it from `./providers`.

Replace these import lines:

```ts
import { FakeEmbedder } from './embedder/fake'
import { WorkersAiEmbedder } from './embedder/workers-ai'
import type { Embedder } from './embedder/types'
```

with:

```ts
import { selectEmbedder } from './providers'
import type { Embedder } from './embedder/types'
```

(`Embedder` is still needed for the `indexCorpus()` parameter type.)

Then delete the entire local `selectEmbedder` function (the block starting `function selectEmbedder(): Embedder {` through its closing `}`). The CLI guard's call `const embedder = selectEmbedder()` now resolves to the imported one — no other change.

- [ ] **Step 5: Run the tests to verify both pass**

Run: `pnpm exec vitest run src/retrieval/providers.test.ts src/retrieval/index-corpus.test.ts`
Expected: PASS — `providers.test.ts` (4 tests) and the unchanged `index-corpus.test.ts` integration suite (4 tests; needs Colima/Docker).

- [ ] **Step 6: Commit**

```bash
git add src/retrieval/providers.ts src/retrieval/providers.test.ts src/retrieval/index-corpus.ts
git commit -m "refactor(retrieval): extract selectEmbedder + add selectReranker (shared CLI provider glue)"
```

---

### Task 6: `retrieve:query` CLI

**Files:**

- Create: `src/retrieval/retrieve-query.ts`
- Test: `src/retrieval/retrieve-query.test.ts`
- Modify: `package.json` (add the script)

- [ ] **Step 1: Write the failing test (formatHit only — the CLI guard is exercised manually)**

`src/retrieval/retrieve-query.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { formatHit } from './retrieve-query'
import type { FusedHit } from './retrieve/rrf'

describe('formatHit', () => {
  it('renders rank, citation, arms, both scores, and a snippet', () => {
    const hit: FusedHit = {
      chunk: {
        chunkId: 'inscode-790.03-c',
        corpus: 'ca',
        instrument: 'Ins. Code',
        section: '790.03',
        subsectionPath: ['c'],
        citation: 'Cal. Ins. Code § 790.03(c)',
        heading: null,
        contextPrefix: '',
        body: 'The insurer shall effectuate prompt fair and equitable settlement.',
        charCount: 65,
        source: {
          url: 'https://x.test',
          retrievedDate: '2026-06-06',
          instrument: 'Ins. Code',
          sectionLabel: '§ 790.03',
          sourceDocVersion: '1',
        },
      },
      rank: 1,
      rerankScore: 0.93,
      rrfScore: 0.0325,
      arms: ['dense', 'sparse'],
    }
    const out = formatHit(hit)
    expect(out).toContain('1. Cal. Ins. Code § 790.03(c)')
    expect(out).toContain('[dense+sparse]')
    expect(out).toContain('rrf=0.0325')
    expect(out).toContain('rerank=0.9300')
    expect(out).toContain('The insurer shall effectuate prompt fair')
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/retrieve-query.test.ts`
Expected: FAIL — cannot resolve `./retrieve-query`.

- [ ] **Step 3: Write the CLI**

`src/retrieval/retrieve-query.ts`:

```ts
import { pathToFileURL } from 'node:url'
import { createPool } from './store/client'
import { selectEmbedder, selectReranker } from './providers'
import { retrieve } from './retrieve/retrieve'
import type { FusedHit } from './retrieve/rrf'

/** One-line, human-legible rendering of a retrieved hit. */
export function formatHit(hit: FusedHit): string {
  const snippet = hit.chunk.body.slice(0, 100).replace(/\s+/g, ' ').trim()
  return (
    `${hit.rank}. ${hit.chunk.citation}  [${hit.arms.join('+')}]  ` +
    `rrf=${hit.rrfScore.toFixed(4)} rerank=${hit.rerankScore.toFixed(4)}\n   ${snippet}…`
  )
}

// CLI entry: `pnpm run retrieve:query "<question>"`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const query = process.argv.slice(2).join(' ').trim()
  if (!query) {
    console.error('usage: pnpm run retrieve:query "<question>"')
    process.exit(1)
  }
  const pool = createPool()
  try {
    const hits = await retrieve(
      pool,
      { embedder: selectEmbedder(), reranker: selectReranker() },
      query,
    )
    if (hits.length === 0) {
      console.log('no results')
    } else {
      for (const hit of hits) console.log(formatHit(hit))
    }
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/retrieve-query.test.ts`
Expected: PASS (1 test).

- [ ] **Step 5: Add the package.json script**

In `package.json`, in `"scripts"`, add after the `"index:corpus"` line (add a comma to that line):

```json
    "index:corpus": "tsx src/retrieval/index-corpus.ts",
    "retrieve:query": "tsx src/retrieval/retrieve-query.ts"
```

- [ ] **Step 6: Commit**

```bash
git add src/retrieval/retrieve-query.ts src/retrieval/retrieve-query.test.ts package.json
git commit -m "feat(retrieval): add the retrieve:query CLI (hybrid retrieve over the indexed corpus)"
```

---

### Task 7: Expose the public surface (`index.ts`)

**Files:**

- Modify: `src/retrieval/index.ts`

- [ ] **Step 1: Add the new exports**

Append to `src/retrieval/index.ts` (after the existing `export { loadChunks, indexCorpus } from './index-corpus'` line):

```ts
export type { Reranker, RerankResult } from './reranker/types'
export { FakeReranker } from './reranker/fake'
export { WorkersAiReranker, parseRerank } from './reranker/workers-ai'

export type {
  ArmName,
  RankedArm,
  FusedCandidate,
  FusedHit,
} from './retrieve/rrf'
export { reciprocalRankFusion } from './retrieve/rrf'
export type { RetrieveParams } from './retrieve/params'
export { DEFAULT_PARAMS } from './retrieve/params'
export type { RetrieveDeps } from './retrieve/retrieve'
export { retrieve } from './retrieve/retrieve'
```

(`providers.ts` is intentionally **not** exported — it reads `process.env` and is Node-CLI-only, not part of the importable domain surface.)

- [ ] **Step 2: Verify typecheck passes**

Run: `pnpm run typecheck`
Expected: PASS — no type errors; all re-exported symbols resolve.

- [ ] **Step 3: Commit**

```bash
git add src/retrieval/index.ts
git commit -m "feat(retrieval): expose reranker + hybrid retrieve on the #/retrieval surface"
```

---

### Task 8: Record the landed slice in the docs

**Files:**

- Modify: `README.md` (roadmap checkbox)
- Modify: `CLAUDE.md` (commands + layout)
- Modify: `docs/architecture.md` (retrieval note)

- [ ] **Step 1: Check off the roadmap item**

In `README.md`, under the M1 roadmap list, change:

```markdown
- [ ] Hybrid retrieve (dense + sparse, RRF fusion) + rerank
```

to:

```markdown
- [x] Hybrid retrieve (dense + sparse, RRF fusion) + rerank
```

- [ ] **Step 2: Document the CLI in CLAUDE.md**

In `CLAUDE.md`, in the Commands section, find the sentence describing `index:corpus` (the line that begins `` `pnpm run index:corpus` ``). Immediately after that sentence, add:

```markdown
`pnpm run retrieve:query "<question>"` — run the cheap-path hybrid retrieve (embed query → dense+sparse → RRF → rerank) over the already-indexed store and print ranked, cited hits; `EMBEDDER=fake RERANKER=fake` runs fully offline, or set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI embedder + `@cf/baai/bge-reranker-base` reranker.
```

In the Layout section, find the clause listing the domain folders that exist (`` `src/ingest` … and `src/shared` … exist; `src/retrieval` … ``). Update the description of `src/retrieval` to note the new subfolders: it now contains `embedder/`, `store/`, `reranker/`, and `retrieve/`.

- [ ] **Step 3: Note the slice in architecture.md**

In `docs/architecture.md`, find the **Hybrid retrieval** bullet (the line beginning `- **Hybrid retrieval** — dense vector similarity`). Append one sentence to that bullet:

```markdown
_(Landed: `retrieve()` in `src/retrieval/retrieve` fuses `denseSearch` + `sparseSearch` via RRF on rank, then reranks; the cheap path of the gate — agentic loop, citations, and refuse guard are later slices.)_
```

- [ ] **Step 4: Commit**

```bash
git add README.md CLAUDE.md docs/architecture.md
git commit -m "docs(retrieval): record the hybrid-retrieve + rerank slice (roadmap, commands, architecture)"
```

---

### Final verification (run before opening the PR)

- [ ] **Run the full gate**

Run: `pnpm check`
Expected: PASS — typecheck + Oxlint (incl. the D8 import-boundary rule) + Oxfmt `--check` + the full Vitest suite (unit + integration; Colima/Docker must be running). If Oxfmt flags formatting, run `pnpm run format` and amend the relevant commit.

- [ ] **Run the production build**

Run: `pnpm run build`
Expected: PASS — and no `pg`/reranker/Postgres code in the client bundle (nothing under `src/routes` imports `#/retrieval`).

- [ ] **Manual sanity (developer-only, needs a Cloudflare token + an indexed store)**

```bash
# offline, deterministic — proves the wiring end-to-end with no creds:
EMBEDDER=fake RERANKER=fake DATABASE_URL=... pnpm run index:corpus
EMBEDDER=fake RERANKER=fake DATABASE_URL=... pnpm run retrieve:query "claims acknowledgement timeline"

# real models — the sanity eyeball (top hits should name plausible §2695.7 / §790.03(h) subsections):
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... DATABASE_URL=... pnpm run index:corpus
CLOUDFLARE_ACCOUNT_ID=... CLOUDFLARE_API_TOKEN=... DATABASE_URL=... pnpm run retrieve:query "how long does an insurer have to accept or deny a claim?"
```

Expected: ranked hits print with `citation [arms] rrf=… rerank=…` + snippet. _Sane, not scored — scoring is M3._

---

## Self-Review

**Spec coverage:**

- RRF fusion on rank + provenance → Task 3. ✓
- `Reranker` interface + `FakeReranker` + `WorkersAiReranker` + `parseRerank` → Tasks 1–2. ✓
- `retrieve()` composition (embed→dense+sparse concurrent→RRF→rerank→finalK) → Task 4. ✓
- `DEFER:D5` params in one file → Task 4 (params.ts). ✓
- `retrieve:query` CLI, env-selected fakes → Tasks 5–6. ✓
- Public surface additions → Task 7. ✓
- Unit tests (RRF, FakeReranker, parseRerank) + Testcontainers integration (hybrid union, rerank-applied, finalK) → Tasks 1–4. ✓ (Pure fusion-ordering/tie/rrfK rigor is in the RRF unit test, where ranks are controlled, per the spec's note that dense order is hash-noise under FakeEmbedder.)
- Build green + no client-bundle leak → Final verification. ✓
- Manual real-model sanity → Final verification. ✓

**Placeholder scan:** No TBD/TODO/"handle errors" placeholders. The only `DEFER:D5` markers are the intentional, spec-mandated tuning comments.

**Type consistency:** `RerankResult {index,score}` (Tasks 1,2,4); `Reranker.rerank(query,documents,topN?)` identical across fake/workers-ai/reverseReranker/providers; `RankedArm {name,hits}` + `reciprocalRankFusion(arms,rrfK)` consistent between rrf.ts (Task 3) and retrieve.ts/retrieve.test.ts (Task 4); `FusedCandidate` (pre-rerank, has `rank`/`rrfScore`/`arms`) vs `FusedHit` (`Omit<…,'rank'> & {rank,rerankScore}`) used correctly — RRF returns `FusedCandidate[]`, `retrieve()` returns `FusedHit[]`, `formatHit` consumes `FusedHit`. `selectEmbedder`/`selectReranker` signatures match between providers.ts (Task 5) and both CLIs. ✓

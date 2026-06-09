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

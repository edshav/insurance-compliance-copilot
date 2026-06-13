import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Pool } from 'pg'
import type { Chunk } from '#/shared'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import {
  denseSearch,
  sparseSearch,
  upsertChunks,
  upsertEmbeddings,
} from './chunk-store'
import { FakeEmbedder } from '../embedder/fake'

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
    ).rejects.toThrow(/embedded dim 2 != actual vector length 3/)
  })
})

function chunkFixture(id: string, text: string, sub: string): Chunk {
  return {
    id,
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
      { citation: `Cal. Ins. Code § 790.03(${sub})`, role: 'anchor', text },
    ],
    text,
    embeddingInput: `Cal. Ins. Code § 790.03; subsection (${sub}):\n${text}`,
    charCount: text.length,
    source: {
      url: 'https://example.test/790.03',
      retrievedDate: '2026-06-06',
      instrument: 'Ins. Code',
      sectionLabel: '§ 790.03',
      sourceDocVersion: '1',
    },
  }
}

describe('chunk-store (integration)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = [
    chunkFixture(
      'inscode-790.03-a',
      'misrepresenting the terms of any policy',
      'a',
    ),
    chunkFixture(
      'inscode-790.03-b',
      'making false or fraudulent statements',
      'b',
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

  it('upsert is idempotent (re-running does not duplicate rows)', async () => {
    const vectors = await embedder.embed(
      chunks.map((c) => c.embeddingInput),
      'document',
    )
    await upsertChunks(db.pool, chunks, {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
    const { rows } = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM chunks',
    )
    expect(rows[0].n).toBe(2)
    const e = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM embeddings',
    )
    expect(e.rows[0].n).toBe(2)
  })

  it('denseSearch returns the exact-match chunk first', async () => {
    const target = chunks[0]
    const [queryVec] = await embedder.embed([target.embeddingInput], 'query')
    const hits = await denseSearch(db.pool, queryVec, 2, embedder.id)
    expect(hits[0].chunk.chunkId).toBe(target.id)
    expect(hits[0].rank).toBe(1)
    expect(hits[0].chunk.citation).toBe(target.anchor.citation)
  })

  it('sparseSearch finds a chunk by a distinctive term', async () => {
    const hits = await sparseSearch(db.pool, 'fraudulent statements', 5)
    expect(hits.map((h) => h.chunk.chunkId)).toContain('inscode-790.03-b')
    expect(hits[0].rank).toBe(1)
  })
})

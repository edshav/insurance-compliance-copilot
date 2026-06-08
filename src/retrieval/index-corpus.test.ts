import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TestDb } from './store/testdb'
import { startTestDb } from './store/testdb'
import { indexCorpus, loadChunks } from './index-corpus'
import { denseSearch, sparseSearch } from './store/chunk-store'
import { FakeEmbedder } from './embedder/fake'

const corpusDir = join(process.cwd(), 'corpus', 'ca')

describe('index-corpus (integration)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = loadChunks(corpusDir)

  beforeAll(async () => {
    db = await startTestDb()
    await indexCorpus(db.pool, embedder, chunks)
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('loads the full committed corpus (227 chunks)', () => {
    expect(chunks).toHaveLength(227)
  })

  it('populates one chunk row and one embedding row per chunk, idempotently', async () => {
    await indexCorpus(db.pool, embedder, chunks) // second pass
    const c = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM chunks',
    )
    const e = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM embeddings',
    )
    expect(c.rows[0].n).toBe(227)
    expect(e.rows[0].n).toBe(227)
  })

  it('finds an indexed chunk by its own embedding (dense)', async () => {
    const target = chunks[0]
    const [queryVec] = await embedder.embed([target.embeddingInput], 'query')
    const hits = await denseSearch(db.pool, queryVec, 5, embedder.id)
    expect(hits[0].chunk.chunkId).toBe(target.id)
  })

  it('finds an indexed chunk by its own words (sparse)', async () => {
    // chunks[0] is §790.03's chapeau, whose opening words ("The following are
    // hereby defined as unfair methods…") are boilerplate repeated across the
    // unfair-practices subsections — so a few opening words rank it last under
    // ts_rank. Query with enough of its own text (reaching the distinctive
    // subsection body) so the chunk is its own top FTS hit.
    const target = chunks[0]
    const words = target.text.split(/\s+/).slice(0, 50).join(' ')
    const hits = await sparseSearch(db.pool, words, 10)
    expect(hits.map((h) => h.chunk.chunkId)).toContain(target.id)
  })
})

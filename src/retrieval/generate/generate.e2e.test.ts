// src/retrieval/generate/generate.e2e.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import type { TestDb } from '../store/testdb'
import { startTestDb } from '../store/testdb'
import { upsertChunks } from '../store/chunk-store'
import { FakeEmbedder } from '../embedder/fake'
import { FakeReranker } from '../reranker/fake'
import { retrieve } from '../retrieve/retrieve'
import { FakeGenerator } from './fake'
import { generateAnswer } from './generate'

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

describe('generate (e2e: index -> retrieve -> generateAnswer)', () => {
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

  it('produces an answered result whose quotes are verbatim-present in the cited chunk', async () => {
    const query = 'claim'
    const hits = await retrieve(
      db.pool,
      { embedder, reranker: new FakeReranker() },
      query,
    )
    expect(hits.length).toBeGreaterThan(0)

    const out = await generateAnswer(query, hits, {
      generator: new FakeGenerator(),
    })
    expect(out.kind).toBe('answered')
    if (out.kind !== 'answered') return
    expect(out.claims.length).toBeGreaterThan(0)
    for (const claim of out.claims) {
      const src = hits.find((h) => h.chunk.chunkId === claim.chunkId)
      expect(src, 'claim chunkId resolves to a retrieved hit').toBeDefined()
      // M3's citation-span check, in miniature: the quote is verbatim in the body.
      expect(src!.chunk.body).toContain(claim.quote)
    }
  })

  it('refuses no_retrieval when nothing matches either arm', async () => {
    const hits = await retrieve(
      db.pool,
      { embedder, reranker: new FakeReranker() },
      'zzzznonexistentterm',
      {
        denseK: 0,
        sparseK: 5,
      },
    )
    const out = await generateAnswer('zzzznonexistentterm', hits, {
      generator: new FakeGenerator(),
    })
    expect(out).toEqual({ kind: 'refused', reason: 'no_retrieval' })
  })
})

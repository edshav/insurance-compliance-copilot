// src/retrieval/loop/orchestrate.e2e.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import type { TestDb } from '../store/testdb'
import { startTestDb } from '../store/testdb'
import { upsertChunks } from '../store/chunk-store'
import { FakeEmbedder } from '../embedder/fake'
import { FakeReranker } from '../reranker/fake'
import { retrieve } from '../retrieve/retrieve'
import { FakeGenerator } from '../generate/fake'
import { generateAnswer } from '../generate/generate'
import { FakeLoopReasoner } from './reasoner/fake'
import { answerQuestion } from './orchestrate'

function chunkFixture(section: string, sub: string, body: string): Chunk {
  return {
    id: `ccr-${section}-${sub}`,
    anchor: {
      path: {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section,
        subsectionPath: [sub],
      },
      citation: `10 CCR § ${section}(${sub})`,
    },
    contextPrefix: `10 CCR § ${section}; subsection (${sub}):`,
    segments: [
      { citation: `10 CCR § ${section}(${sub})`, role: 'anchor', text: body },
    ],
    text: body,
    embeddingInput: `10 CCR § ${section}; subsection (${sub}):\n${body}`,
    charCount: body.length,
    source: {
      url: `https://example.test/${section}`,
      retrievedDate: '2026-06-09',
      instrument: '10 CCR',
      sectionLabel: `§ ${section}`,
      sourceDocVersion: '1',
    },
  }
}

describe('answerQuestion (e2e: index -> route(complex) -> loop -> generate)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = [
    chunkFixture(
      '2695.5',
      'a',
      'The insurer shall acknowledge receipt of the claim communication.',
    ),
    chunkFixture(
      '2695.7',
      'b',
      'The insurer shall settle the claim promptly and fairly.',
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

  it('routes a comparison query to the complex path and returns an answered result', async () => {
    const reranker = new FakeReranker()
    const out = await answerQuestion(
      'Compare how the insurer must acknowledge versus settle the claim.',
      {
        retrieve: (q) => retrieve(db.pool, { embedder, reranker }, q),
        generate: (q, hits) =>
          generateAnswer(q, hits, { generator: new FakeGenerator() }),
        // needsFollowup so the self-check loop genuinely runs an extra round
        // (assess insufficient once -> re-retrieve) against the real store,
        // rather than the default reasoner short-circuiting at round 1.
        reasoner: new FakeLoopReasoner({ mode: 'needsFollowup' }),
      },
    )
    expect(out.route.complexity).toBe('complex')
    expect(out.route.signals).toContain('comparison')
    expect(out.iterations).toBe(2)
    expect(out.answer.kind).toBe('answered')
  })
})

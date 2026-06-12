import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import { chunksByCitation, upsertChunks } from './chunk-store'
import { FakeEmbedder } from '../embedder/fake'

function chunkAt(sub: string[], text: string): Chunk {
  const subs = sub.map((s) => `(${s})`).join('')
  const id = `10ccr-2695.5${sub.length ? `-${sub.join('.')}` : ''}`
  return {
    id,
    anchor: {
      path: {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section: '2695.5',
        subsectionPath: sub,
      },
      citation: `10 CCR § 2695.5${subs}`,
    },
    contextPrefix: `10 CCR § 2695.5; subsection ${subs}:`,
    segments: [{ citation: `10 CCR § 2695.5${subs}`, role: 'anchor', text }],
    text,
    embeddingInput: `10 CCR § 2695.5${subs}:\n${text}`,
    charCount: text.length,
    source: {
      url: 'https://example.test/2695.5',
      retrievedDate: '2026-06-06',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: '1',
    },
  }
}

const chunks = [
  chunkAt(['e'], 'upon receiving notice of claim, every insurer shall'),
  chunkAt(['e', '1'], 'acknowledge receipt within fifteen (15) calendar days'),
  chunkAt(['e', '2'], 'provide necessary forms and instructions'),
  chunkAt(['f'], 'an unrelated subsection about claim denial'),
]

describe('chunksByCitation (integration)', () => {
  let db: TestDb

  beforeAll(async () => {
    db = await startTestDb()
    const embedder = new FakeEmbedder()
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

  const path = (sub: string[]) => ({
    jurisdiction: 'CA' as const,
    instrument: '10 CCR' as const,
    section: '2695.5',
    subsectionPath: sub,
  })

  it('returns the exact chunk plus its broader parents for a deep citation', async () => {
    const out = await chunksByCitation(db.pool, path(['e', '1']))
    expect(out.map((c) => c.chunkId)).toEqual([
      '10ccr-2695.5-e',
      '10ccr-2695.5-e.1',
    ])
  })

  it('returns the subtree for a broad citation', async () => {
    const out = await chunksByCitation(db.pool, path(['e']))
    expect(out.map((c) => c.chunkId)).toEqual([
      '10ccr-2695.5-e',
      '10ccr-2695.5-e.1',
      '10ccr-2695.5-e.2',
    ])
  })

  it('excludes other sections entirely', async () => {
    const out = await chunksByCitation(db.pool, {
      ...path(['e']),
      section: '2695.7',
    })
    expect(out).toEqual([])
  })

  it('caps the result deterministically', async () => {
    const out = await chunksByCitation(db.pool, path(['e']), 2)
    expect(out.map((c) => c.chunkId)).toEqual([
      '10ccr-2695.5-e',
      '10ccr-2695.5-e.1',
    ])
  })
})

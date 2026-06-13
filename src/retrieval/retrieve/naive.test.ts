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

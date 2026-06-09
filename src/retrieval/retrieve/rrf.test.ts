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

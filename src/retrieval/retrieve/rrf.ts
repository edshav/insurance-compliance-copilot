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
  rank: number // 1-based position after rerank — replaces the RRF rank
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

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

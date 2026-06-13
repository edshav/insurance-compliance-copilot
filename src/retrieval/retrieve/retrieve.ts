import type { Pool } from 'pg'
import type { Embedder } from '../embedder/types'
import type { Reranker } from '../reranker/types'
import { denseSearch, sparseSearch } from '../store/chunk-store'
import { reciprocalRankFusion } from './rrf'
import type { FusedHit } from './rrf'
import { DEFAULT_PARAMS } from './params'
import type { RetrieveParams } from './params'
import { RETRIEVAL, withSpan } from '#/observability'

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
  return withSpan('retrieve', async (span) => {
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
    if (fused.length === 0) {
      span.setAttribute(RETRIEVAL.K, 0)
      return []
    }

    const candidates = fused.slice(0, p.rerankTopN)
    const docs = candidates.map(
      (c) => `${c.chunk.contextPrefix}\n${c.chunk.body}`,
    )
    const ranked = await reranker.rerank(query, docs, p.finalK)

    const hits = ranked.map((r, i) => {
      const c = candidates[r.index]
      return {
        chunk: c.chunk,
        rank: i + 1,
        rerankScore: r.score,
        rrfScore: c.rrfScore,
        arms: c.arms,
      }
    })

    // D7 retriever attributes — parallel primitive arrays, never array-of-objects.
    // NaN rerank scores (raw cross-encoder logits) are coerced to 0 so the number[]
    // attribute serializes cleanly.
    span.setAttribute(
      RETRIEVAL.CHUNK_IDS,
      hits.map((h) => h.chunk.chunkId),
    )
    span.setAttribute(
      RETRIEVAL.SCORES,
      hits.map((h) => (Number.isFinite(h.rerankScore) ? h.rerankScore : 0)),
    )
    span.setAttribute(
      RETRIEVAL.DOCUMENT_VERSIONS,
      hits.map((h) => h.chunk.source.sourceDocVersion),
    )
    span.setAttribute(
      RETRIEVAL.TOP_SCORE,
      Number.isFinite(hits[0]?.rerankScore) ? hits[0].rerankScore : 0,
    )
    span.setAttribute(RETRIEVAL.K, hits.length)

    return hits
  })
}

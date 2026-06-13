// src/retrieval/retrieve/naive.ts
// The "true naive" retrieval baseline for the M3 before/after delta: dense-only
// top-k over a body-only index (no contextual prefix, no BM25, no RRF, no
// rerank, no agentic loop). Routed through the SAME generateAnswer + refuse
// guard by the caller, so the delta isolates the retrieval-stack lift.
import type { Pool } from 'pg'
import type { Embedder } from '../embedder/types'
import { denseSearch } from '../store/chunk-store'
import type { SearchHit } from '../store/types'
import type { FusedHit } from './rrf'

/** The naive index's embedder id — names the INDEX axis (body-only), distinct
 *  from the full index's model id so both live in the same `embeddings` table. */
export function naiveEmbedderId(embedderId: string): string {
  return `${embedderId}-body`
}

/** Project dense hits into the FusedHit shape generateAnswer/toCitedPassages
 *  consume. No rerank ran, so the cosine `score` stands in for rerankScore and
 *  rrfScore; the single arm is 'dense'. */
export function naiveHitsToFused(hits: SearchHit[]): FusedHit[] {
  return hits.map((h) => ({
    chunk: h.chunk,
    rank: h.rank,
    rerankScore: h.score,
    rrfScore: h.score,
    arms: ['dense'],
  }))
}

/** Dense-only top-k over the body-only index. Embeds the query with the SAME
 *  embedder as the full pipeline (only the indexed text differs), then cosine-
 *  ranks against the naive embedder rows. */
export async function naiveRetrieve(
  pool: Pool,
  embedder: Embedder,
  query: string,
  k: number,
): Promise<FusedHit[]> {
  const [vec] = await embedder.embed([query], 'query')
  const hits = await denseSearch(pool, vec, k, naiveEmbedderId(embedder.id))
  return naiveHitsToFused(hits)
}

/** One reranked input, identified by its position in the documents array. */
export type RerankResult = { index: number; score: number }

export interface Reranker {
  /** Stable id for the reranker span / debug output (e.g. '@cf/baai/bge-reranker-base'). */
  readonly id: string
  /**
   * Score `documents` for relevance to `query`, returning results sorted by
   * descending score. `topN` caps how many are returned (default: all).
   * `index` points back into the input `documents` array.
   */
  rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]>
}

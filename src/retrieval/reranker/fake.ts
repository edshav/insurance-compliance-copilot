import type { Reranker, RerankResult } from './types'

function tokenize(s: string): Set<string> {
  return new Set(s.toLowerCase().match(/[a-z0-9]+/g) ?? [])
}

/**
 * Deterministic, credential-free reranker for CI/tests. Scores each document
 * by unique-token overlap with the query — NOT semantic, but it genuinely
 * reorders, so a test can prove rerank changed the order. The cred-free
 * analog of FakeEmbedder.
 */
export class FakeReranker implements Reranker {
  readonly id = 'fake-reranker'

  async rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    const q = tokenize(query)
    const scored = documents.map((doc, index) => {
      const d = tokenize(doc)
      let overlap = 0
      for (const t of q) {
        if (d.has(t)) overlap++
      }
      return { index, score: overlap }
    })
    scored.sort((a, b) => b.score - a.score || a.index - b.index)
    return topN === undefined ? scored : scored.slice(0, topN)
  }
}

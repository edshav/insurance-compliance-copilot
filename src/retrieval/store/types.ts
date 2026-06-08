import type { Chunk } from '#/shared'

/** What the store returns — its own row↔domain mapping (segments are not stored). */
export type RetrievedChunk = {
  chunkId: string
  corpus: string
  instrument: string
  section: string
  subsectionPath: string[]
  citation: string
  heading: string | null
  contextPrefix: string
  body: string
  charCount: number
  source: Chunk['source']
}

/** One search result. `rank` is 1-based; the next slice's RRF fuses on it. */
export type SearchHit = {
  chunk: RetrievedChunk
  rank: number
  score: number
}

/** Vectors for one embedder, index-aligned to the chunks passed to upsertChunks. */
export type EmbeddedVectors = {
  embedder: string
  dim: number
  vectors: number[][]
}

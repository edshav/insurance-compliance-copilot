export type EmbedMode = 'document' | 'query'

export interface Embedder {
  /** Stable id written to `embeddings.embedder` (e.g. '@cf/baai/bge-m3'). */
  readonly id: string
  /** Vector dimension written to `embeddings.dim`. */
  readonly dim: number
  /** Embed a batch; returns one vector per input, in order. */
  embed(texts: string[], mode: EmbedMode): Promise<number[][]>
}

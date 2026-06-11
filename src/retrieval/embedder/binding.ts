// src/retrieval/embedder/binding.ts
import type { AiRunner } from '../ai-binding'
import type { Embedder, EmbedMode } from './types'
import { parseEmbeddings } from './workers-ai'
import type { WorkersAiResponse } from './workers-ai'

/** env.AI-binding embedder (D11 co-located path) for QUERY-scale inputs — one
 *  call per embed, no token budgeting. Corpus indexing stays on the REST
 *  WorkersAiEmbedder + planBatches (the CLI path). */
export class BindingEmbedder implements Embedder {
  readonly id: string
  readonly dim: number
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string; dim?: number } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/baai/bge-m3'
    this.dim = opts.dim ?? 1024
  }

  async embed(texts: string[], _mode: EmbedMode): Promise<number[][]> {
    const out = await this.ai.run(this.id, { text: texts })
    return parseEmbeddings(out as WorkersAiResponse)
  }
}

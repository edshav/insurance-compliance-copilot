// src/retrieval/reranker/binding.ts
import type { AiRunner } from '../ai-binding'
import type { Reranker, RerankResult } from './types'
import { parseRerank } from './workers-ai'
import type { WorkersAiRerankResponse } from './workers-ai'

/** env.AI-binding reranker (D11 co-located path); REST WorkersAiReranker
 *  remains the CLI path. */
export class BindingReranker implements Reranker {
  readonly id: string
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/baai/bge-reranker-base'
  }

  async rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    const inputs: Record<string, unknown> = {
      query,
      contexts: documents.map((text) => ({ text })),
    }
    if (topN !== undefined) inputs.top_k = topN
    const out = await this.ai.run(this.id, inputs)
    return parseRerank(out as WorkersAiRerankResponse)
  }
}

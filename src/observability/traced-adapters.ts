// src/observability/traced-adapters.ts
// Span decorators over the retrieval adapter seams. Wired at the composition root
// (src/server/adapters.ts) so the retrieval adapters themselves stay span-free.
// Imports retrieval interfaces TYPE-ONLY — no runtime dependency on #/retrieval,
// so no import cycle with the retrieval files that import #/observability.
import type {
  CitedPassage,
  Embedder,
  EmbedMode,
  GenerationContext,
  Generator,
  LoopPlan,
  LoopReasoner,
  RawGeneration,
  Reranker,
  RerankResult,
  SufficiencyVerdict,
} from '#/retrieval'
import type { DiffProposer, ProposeContext, RawProposal } from '#/workbench'
import { GEN_AI, LOOP, OP, RERANK } from './semconv'
import { withSpan } from './span'

export class TracedEmbedder implements Embedder {
  constructor(private readonly inner: Embedder) {}
  get id(): string {
    return this.inner.id
  }
  get dim(): number {
    return this.inner.dim
  }
  embed(texts: string[], mode: EmbedMode): Promise<number[][]> {
    return withSpan(`embed_${mode}`, (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.EMBEDDINGS)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute(GEN_AI.INPUT_COUNT, texts.length)
      return this.inner.embed(texts, mode)
    })
  }
}

export class TracedReranker implements Reranker {
  constructor(private readonly inner: Reranker) {}
  get id(): string {
    return this.inner.id
  }
  rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    return withSpan('rerank', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.RERANK)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute(RERANK.DOCUMENT_COUNT, documents.length)
      if (topN !== undefined) span.setAttribute(RERANK.TOP_N, topN)
      const out = await this.inner.rerank(query, documents, topN)
      span.setAttribute(RERANK.RESULT_COUNT, out.length)
      return out
    })
  }
}

export class TracedGenerator implements Generator {
  constructor(private readonly inner: Generator) {}
  get id(): string {
    return this.inner.id
  }
  generate(ctx: GenerationContext): Promise<RawGeneration> {
    return withSpan('generate', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.CHAT)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute(GEN_AI.PASSAGE_COUNT, ctx.passages.length)
      const out = await this.inner.generate(ctx)
      // Token usage (gen_ai.usage.*) is intentionally not captured here —
      // RawGeneration drops the Workers AI usage block before surfacing the result.
      span.setAttribute(GEN_AI.RESPONSE_REFUSED, out.refused)
      return out
    })
  }
}

export class TracedLoopReasoner implements LoopReasoner {
  constructor(private readonly inner: LoopReasoner) {}
  get id(): string {
    return this.inner.id
  }
  plan(query: string): Promise<LoopPlan> {
    return withSpan('plan', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.CHAT)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      const out = await this.inner.plan(query)
      span.setAttribute(LOOP.PLANNED_QUERIES, out.queries.length)
      return out
    })
  }
  assess(query: string, passages: CitedPassage[]): Promise<SufficiencyVerdict> {
    return withSpan('assess', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.CHAT)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute(LOOP.PASSAGE_COUNT, passages.length)
      const out = await this.inner.assess(query, passages)
      span.setAttribute(LOOP.SUFFICIENT, out.sufficient)
      span.setAttribute(LOOP.FOLLOWUPS, out.followups.length)
      return out
    })
  }
}

export class TracedDiffProposer implements DiffProposer {
  constructor(private readonly inner: DiffProposer) {}
  get id(): string {
    return this.inner.id
  }
  propose(ctx: ProposeContext): Promise<RawProposal> {
    return withSpan('propose_diff', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.CHAT)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute(GEN_AI.PASSAGE_COUNT, ctx.passages.length)
      return this.inner.propose(ctx)
    })
  }
}

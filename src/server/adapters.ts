import {
  BindingEmbedder,
  BindingGenerator,
  BindingLoopReasoner,
  BindingReranker,
  FakeEmbedder,
  FakeGenerator,
  FakeLoopReasoner,
  FakeReranker,
  withGateway,
} from '#/retrieval'
import type {
  AiRunner,
  Embedder,
  Generator,
  LoopReasoner,
  Reranker,
} from '#/retrieval'
import { BindingDiffProposer, FakeDiffProposer } from '#/workbench'
import type { DiffProposer } from '#/workbench'
import {
  TracedDiffProposer,
  TracedEmbedder,
  TracedGenerator,
  TracedLoopReasoner,
  TracedReranker,
} from '#/observability'
import type { ServiceEnv } from './env'

export type PipelineAdapters = {
  embedder: Embedder
  reranker: Reranker
  generator: Generator
  reasoner: LoopReasoner
}

/** Route the binding through the configured AI Gateway (D29); identity when
 *  AI_GATEWAY_ID is unset. Only reached on the non-fake (real-binding) path. */
function resolveAi(cfg: ServiceEnv): AiRunner {
  return cfg.gatewayId ? withGateway(cfg.ai, cfg.gatewayId) : cfg.ai
}

export function buildPipelineAdapters(cfg: ServiceEnv): PipelineAdapters {
  if (cfg.fake) {
    return {
      embedder: new TracedEmbedder(new FakeEmbedder()),
      reranker: new TracedReranker(new FakeReranker()),
      generator: new TracedGenerator(new FakeGenerator()),
      reasoner: new TracedLoopReasoner(new FakeLoopReasoner()),
    }
  }
  const ai = resolveAi(cfg)
  return {
    embedder: new TracedEmbedder(new BindingEmbedder(ai)),
    reranker: new TracedReranker(new BindingReranker(ai)),
    generator: new TracedGenerator(new BindingGenerator(ai)),
    reasoner: new TracedLoopReasoner(new BindingLoopReasoner(ai)),
  }
}

export function buildProposer(cfg: ServiceEnv): DiffProposer {
  if (cfg.fake) {
    return new TracedDiffProposer(new FakeDiffProposer())
  }
  return new TracedDiffProposer(new BindingDiffProposer(resolveAi(cfg)))
}

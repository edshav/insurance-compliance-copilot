import {
  BindingEmbedder,
  BindingGenerator,
  BindingLoopReasoner,
  BindingReranker,
  FakeEmbedder,
  FakeGenerator,
  FakeLoopReasoner,
  FakeReranker,
} from '#/retrieval'
import type { Embedder, Generator, LoopReasoner, Reranker } from '#/retrieval'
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

export function buildPipelineAdapters(cfg: ServiceEnv): PipelineAdapters {
  const base: PipelineAdapters = cfg.fake
    ? {
        embedder: new FakeEmbedder(),
        reranker: new FakeReranker(),
        generator: new FakeGenerator(),
        reasoner: new FakeLoopReasoner(),
      }
    : {
        embedder: new BindingEmbedder(cfg.ai),
        reranker: new BindingReranker(cfg.ai),
        generator: new BindingGenerator(cfg.ai),
        reasoner: new BindingLoopReasoner(cfg.ai),
      }
  return {
    embedder: new TracedEmbedder(base.embedder),
    reranker: new TracedReranker(base.reranker),
    generator: new TracedGenerator(base.generator),
    reasoner: new TracedLoopReasoner(base.reasoner),
  }
}

export function buildProposer(cfg: ServiceEnv): DiffProposer {
  const base = cfg.fake
    ? new FakeDiffProposer()
    : new BindingDiffProposer(cfg.ai)
  return new TracedDiffProposer(base)
}

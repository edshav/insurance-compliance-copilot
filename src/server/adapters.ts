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
import type { ServiceEnv } from './env'

export type PipelineAdapters = {
  embedder: Embedder
  reranker: Reranker
  generator: Generator
  reasoner: LoopReasoner
}

export function buildPipelineAdapters(cfg: ServiceEnv): PipelineAdapters {
  if (cfg.fake) {
    return {
      embedder: new FakeEmbedder(),
      reranker: new FakeReranker(),
      generator: new FakeGenerator(),
      reasoner: new FakeLoopReasoner(),
    }
  }
  return {
    embedder: new BindingEmbedder(cfg.ai),
    reranker: new BindingReranker(cfg.ai),
    generator: new BindingGenerator(cfg.ai),
    reasoner: new BindingLoopReasoner(cfg.ai),
  }
}

export function buildProposer(cfg: ServiceEnv): DiffProposer {
  return cfg.fake ? new FakeDiffProposer() : new BindingDiffProposer(cfg.ai)
}

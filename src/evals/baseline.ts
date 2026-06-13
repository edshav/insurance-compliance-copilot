// src/evals/baseline.ts
// Shared capture + delta helpers for eval:delta (and reusable by eval:score).
// The naive run is dense-only top-k → the SAME generateAnswer/refuse guard, so
// the full−naive delta isolates the retrieval-stack lift.
import type { Pool } from 'pg'
import {
  DEFAULT_PARAMS,
  answerQuestion,
  generateAnswer,
  naiveRetrieve,
  retrieve,
  toCitedPassages,
} from '#/retrieval'
import type {
  Embedder,
  Generator,
  GroundedAnswer,
  LoopReasoner,
  Reranker,
} from '#/retrieval'
import type { Scorecard } from './score'
import type { GoldenOutput } from './schema'

/** Flatten a pipeline answer into the GoldenOutput answer shape. */
export function projectAnswer(a: GroundedAnswer): GoldenOutput['answer'] {
  if (a.kind === 'refused')
    return { kind: 'refused', reason: a.reason, detail: a.detail }
  return { kind: 'answered', text: a.answer, claims: a.claims }
}

export type FullDeps = {
  embedder: Embedder
  reranker: Reranker
  generator: Generator
  reasoner: LoopReasoner
}

/** The full gate-aware pipeline (hybrid retrieve + rerank + agentic loop). */
export async function runFullPipeline(
  pool: Pool,
  deps: FullDeps,
  question: string,
): Promise<GoldenOutput> {
  const r = await answerQuestion(question, {
    retrieve: (q) =>
      retrieve(pool, { embedder: deps.embedder, reranker: deps.reranker }, q),
    generate: (q, hits) =>
      generateAnswer(q, hits, { generator: deps.generator }),
    reasoner: deps.reasoner,
  })
  return {
    id: '',
    question,
    answer: projectAnswer(r.answer),
    passages: r.passages,
    route: { ...r.route, iterations: r.iterations },
  }
}

/** The naive baseline: dense-only top-k → the same generate + refuse guard. */
export async function runNaivePipeline(
  pool: Pool,
  deps: { embedder: Embedder; generator: Generator },
  question: string,
): Promise<GoldenOutput> {
  const hits = await naiveRetrieve(
    pool,
    deps.embedder,
    question,
    DEFAULT_PARAMS.finalK,
  )
  const answer = await generateAnswer(question, hits, {
    generator: deps.generator,
  })
  return {
    id: '',
    question,
    answer: projectAnswer(answer),
    passages: toCitedPassages(hits),
    route: { complexity: 'cheap', signals: ['naive-baseline'], iterations: 0 },
  }
}

export type Delta = {
  full: Scorecard
  naive: Scorecard
  delta: Pick<Scorecard, 'retrieval' | 'generation' | 'refusal'>
}

/** Per-metric full − naive over the layered scorecards (the headline number). */
export function computeDelta(
  full: Scorecard,
  naive: Scorecard,
): Delta['delta'] {
  return {
    retrieval: {
      citationRecall:
        full.retrieval.citationRecall - naive.retrieval.citationRecall,
      citationMrr: full.retrieval.citationMrr - naive.retrieval.citationMrr,
    },
    generation: {
      citationValidity:
        full.generation.citationValidity - naive.generation.citationValidity,
      citationAccuracy:
        full.generation.citationAccuracy - naive.generation.citationAccuracy,
      factFaithfulness:
        full.generation.factFaithfulness - naive.generation.factFaithfulness,
      semanticFaithfulness:
        full.generation.semanticFaithfulness -
        naive.generation.semanticFaithfulness,
    },
    refusal: {
      precision: full.refusal.precision - naive.refusal.precision,
      recall: full.refusal.recall - naive.refusal.recall,
    },
  }
}

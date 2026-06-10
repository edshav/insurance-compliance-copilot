// src/retrieval/loop/orchestrate.ts
import type { FusedHit } from '../retrieve/rrf'
import type { CitedPassage, GroundedAnswer } from '../generate/types'
import { classifyComplexity } from './router'
import type { RouteDecision } from './router'
import { DEFAULT_LOOP_PARAMS } from './params'
import type { LoopParams } from './params'
import type { LoopReasoner } from './reasoner/types'

/** Injected callables — the orchestrator never touches a DB pool itself, so its
 *  control flow is unit-testable offline — plus the LLM loop reasoner. */
export type AgenticDeps = {
  retrieve: (query: string) => Promise<FusedHit[]>
  generate: (query: string, hits: FusedHit[]) => Promise<GroundedAnswer>
  reasoner: LoopReasoner
}

export type AgenticResult = {
  answer: GroundedAnswer
  route: RouteDecision
  iterations: number // retrieve rounds run (cheap path = 1)
}

/** Project accumulated hits to the flat passage contract the reasoner consumes
 *  (the same shape generate.ts builds internally). */
function toPassages(hits: FusedHit[]): CitedPassage[] {
  return hits.map((h) => ({
    chunkId: h.chunk.chunkId,
    citation: h.chunk.citation,
    heading: h.chunk.heading,
    text: h.chunk.body,
    rerankScore: h.rerankScore,
  }))
}

function topHits(acc: Map<string, FusedHit>, cap: number): FusedHit[] {
  return [...acc.values()]
    .sort((a, b) => b.rerankScore - a.rerankScore)
    .slice(0, cap)
}

/**
 * Gate + agentic retrieval loop (D3). Single-clause queries take the cheap path
 * (one retrieve + generate, no loop). Complex queries (multi-section /
 * cross-reference / comparison) decompose via the reasoner, retrieve each, then
 * self-check sufficiency — re-retrieving follow-ups until sufficient or bounded
 * out (maxIterations, or a round that adds no new chunks). The existing refuse
 * guard inside `generate` fires unchanged over the accumulated passages.
 */
export async function answerQuestion(
  query: string,
  deps: AgenticDeps,
  params?: Partial<LoopParams>,
): Promise<AgenticResult> {
  const p = { ...DEFAULT_LOOP_PARAMS, ...params }
  const route = classifyComplexity(query)

  if (route.complexity === 'cheap') {
    const hits = await deps.retrieve(query)
    return { answer: await deps.generate(query, hits), route, iterations: 1 }
  }

  const accumulated = new Map<string, FusedHit>()
  const absorb = (hits: FusedHit[]): number => {
    let added = 0
    for (const h of hits) {
      const cur = accumulated.get(h.chunk.chunkId)
      if (!cur) {
        accumulated.set(h.chunk.chunkId, h)
        added += 1
      } else if (h.rerankScore > cur.rerankScore) {
        accumulated.set(h.chunk.chunkId, h) // keep the best-scored instance
      }
    }
    return added
  }

  // Round 1 — the planned queries (decompose / rewrite). An empty plan falls
  // back to the original query: a degenerate plan is a quality issue, not an
  // operational failure, and the original query is always a safe input.
  const plan = await deps.reasoner.plan(query)
  const planned = plan.queries.length > 0 ? plan.queries : [query]
  for (const q of planned) absorb(await deps.retrieve(q))
  let iterations = 1

  // Self-check / re-retrieve rounds, bounded three ways.
  while (iterations < p.maxIterations) {
    const verdict = await deps.reasoner.assess(
      query,
      toPassages(topHits(accumulated, p.contextCap)),
    )
    if (verdict.sufficient || verdict.followups.length === 0) break
    let added = 0
    for (const q of verdict.followups) added += absorb(await deps.retrieve(q))
    iterations += 1
    if (added === 0) break // no-progress guard
  }

  return {
    answer: await deps.generate(query, topHits(accumulated, p.contextCap)),
    route,
    iterations,
  }
}

// src/retrieval/loop/orchestrate.ts
import type { FusedHit } from '../retrieve/rrf'
import type { CitedPassage, GroundedAnswer } from '../generate/types'
import { toCitedPassages } from '../generate/generate'
import { classifyComplexity } from './router'
import type { RouteDecision } from './router'
import { RETRIEVAL, withSpan } from '#/observability'
import { DEFAULT_LOOP_PARAMS } from './params'
import type { LoopParams } from './params'
import type { LoopReasoner } from './reasoner/types'
import type { StepEmitter } from '../events'

/** Injected callables — the orchestrator never touches a DB pool itself, so its
 *  control flow is unit-testable offline — plus the LLM loop reasoner. */
export type AgenticDeps = {
  retrieve: (query: string) => Promise<FusedHit[]>
  generate: (query: string, hits: FusedHit[]) => Promise<GroundedAnswer>
  reasoner: LoopReasoner
}

export type AgenticResult = {
  answer: GroundedAnswer
  /** The evidence set handed to the final generate call (post-cap) — the card
   *  renders it ("cited passage + source links") and M3 faithfulness evals must
   *  score against it, not a re-retrieval. Matches the generator's own input
   *  exactly while retrieve's finalK / the loop's contextCap stay ≤ generate's
   *  contextTopN (the default — contextCap is single-sourced from it). */
  passages: CitedPassage[]
  route: RouteDecision
  iterations: number // retrieve rounds run (cheap path = 1)
}

function topHits(acc: Map<string, FusedHit>, cap: number): FusedHit[] {
  return [...acc.values()]
    .sort(
      // chunkId tiebreaker (mirrors rrf.ts) so equal rerank scores — and the
      // NaN comparisons the raw cross-encoder logits can produce — yield a
      // stable order instead of a run-to-run-unstable contextCap slice.
      (a, b) =>
        b.rerankScore - a.rerankScore ||
        a.chunk.chunkId.localeCompare(b.chunk.chunkId),
    )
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
  onStep?: StepEmitter,
): Promise<AgenticResult> {
  const p = { ...DEFAULT_LOOP_PARAMS, ...params }
  const route = await withSpan('classify_complexity', async (span) => {
    const r = classifyComplexity(query)
    span.setAttribute(RETRIEVAL.ROUTE, r.complexity)
    span.setAttribute(RETRIEVAL.SIGNALS, r.signals)
    return r
  })
  onStep?.({
    type: 'route',
    complexity: route.complexity,
    signals: route.signals,
  })

  if (route.complexity === 'cheap') {
    const hits = await deps.retrieve(query)
    onStep?.({
      type: 'retrieve',
      round: 1,
      found: hits.length,
      total: hits.length,
    })
    return {
      answer: await deps.generate(query, hits),
      passages: toCitedPassages(hits),
      route,
      iterations: 1,
    }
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
  onStep?.({ type: 'plan', queries: planned.length })
  // Independent retrievals — fire concurrently (like the cheap path's dense +
  // sparse fan-out), then absorb in plan order so dedup tie-breaks stay
  // deterministic regardless of which request resolves first.
  let round1Added = 0
  for (const hits of await Promise.all(planned.map((q) => deps.retrieve(q))))
    round1Added += absorb(hits)
  let iterations = 1
  onStep?.({
    type: 'retrieve',
    round: 1,
    found: round1Added,
    total: accumulated.size,
  })

  // Self-check / re-retrieve rounds, bounded three ways.
  while (iterations < p.maxIterations) {
    const verdict = await deps.reasoner.assess(
      query,
      toCitedPassages(topHits(accumulated, p.contextCap)),
    )
    onStep?.({
      type: 'assess',
      sufficient: verdict.sufficient,
      followups: verdict.followups.length,
    })
    if (verdict.sufficient || verdict.followups.length === 0) break
    let added = 0
    for (const hits of await Promise.all(
      verdict.followups.map((q) => deps.retrieve(q)),
    ))
      added += absorb(hits)
    iterations += 1
    onStep?.({
      type: 'retrieve',
      round: iterations,
      found: added,
      total: accumulated.size,
    })
    if (added === 0) break // no-progress guard
  }

  const finalHits = topHits(accumulated, p.contextCap)
  return {
    answer: await deps.generate(query, finalHits),
    passages: toCitedPassages(finalHits),
    route,
    iterations,
  }
}

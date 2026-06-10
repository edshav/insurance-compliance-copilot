// src/retrieval/loop/reasoner/types.ts
import type { CitedPassage } from '../../generate/types'

/** 1..N retrieval queries — a rewrite of a vague query or a decomposition of a
 *  multi-part one. */
export type LoopPlan = { queries: string[] }

/** Self-check result: are the accumulated passages enough? If not, what to
 *  retrieve next (follow-up queries resolve cross-references). */
export type SufficiencyVerdict = { sufficient: boolean; followups: string[] }

/** The LLM "brain" of the loop — the only non-deterministic part. Two methods
 *  for D3's two verbs: "rewrites the query" (plan) + "self-checks sufficiency"
 *  (assess). Swappable: fake / Workers AI / Gemini-later. */
export interface LoopReasoner {
  readonly id: string
  plan(query: string): Promise<LoopPlan>
  assess(query: string, passages: CitedPassage[]): Promise<SufficiencyVerdict>
}

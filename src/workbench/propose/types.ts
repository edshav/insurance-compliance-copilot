// src/workbench/propose/types.ts
import type { CardPassage } from '../types'

/** Input to the diff proposer: the conflicted clause and the controlling-law
 *  passages fetched by citation from the indexed corpus (server-grounded —
 *  never client-supplied evidence). */
export type ProposeContext = {
  clauseRef: string
  clauseText: string
  passages: CardPassage[]
}

/** The model's raw output — content-UNCHECKED. The deterministic guards in
 *  assemble-diff decide whether it becomes a proposal; the structured diff
 *  (status, citations) is assembled server-side, never model-authored. */
export type RawProposal = {
  revisedClauseText: string
  rationale: string
}

/** The swappable LLM adapter for the propose step (mirrors Generator). */
export interface DiffProposer {
  readonly id: string
  propose(ctx: ProposeContext): Promise<RawProposal>
}

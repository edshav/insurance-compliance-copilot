// src/workbench/types.ts
// Type-only imports from #/retrieval — its index re-exports pg-backed runtime;
// type imports erase, keeping this domain client-bundle-safe.
import type { RefusalReason } from '#/retrieval'
import type { ConformanceStatus } from '#/artifact'

/** One evidence passage as the card renders it ("cited passage + source link"). */
export type CardPassage = {
  chunkId: string
  citation: string // display string, e.g. "10 CCR § 2695.5(e)(1)"
  heading: string | null
  text: string // full chunk body — the cited passage
  sourceUrl: string // official source (leginfo / Cornell LII)
}

/** One verified claim; `quote` is a verbatim substring of its passage's text
 *  (the verifier snaps it to the exact source span). `chunkId` joins to
 *  CardPassage. */
export type CardClaim = {
  text: string
  citation: string
  quote: string
  chunkId: string
}

/** One citation-level match between a claim's cited law and a register row's
 *  controlling citation. `precision` describes the subsection-path relationship:
 *  `exact` = same path; `claim-narrower` = the claim cited a deeper subsection;
 *  `claim-broader` = the claim cited a shallower/parent provision. */
export type ImpactMatch = {
  claimCitation: string // formatted, as displayed on the claim
  controllingCitation: string // formatted from the row's CitationPath
  precision: 'exact' | 'claim-narrower' | 'claim-broader'
}

/** A register row the answer's cited law touches — the impact view's unit.
 *  `rowId` is the future HITL-diff / audit target. */
export type ImpactRow = {
  rowId: string
  clauseRef: string
  clauseText: string
  status: ConformanceStatus
  matches: ImpactMatch[]
}

export type CardRoute = {
  complexity: 'cheap' | 'complex'
  signals: string[]
  iterations: number
}

/** The card view-model — the generative-UI contract (D23): the M3 streaming
 *  agent emits this same shape as a tool-call result. */
export type AnswerCardPayload =
  | {
      kind: 'answered'
      question: string
      answer: string
      claims: CardClaim[]
      passages: CardPassage[] // the evidence set the generator actually saw
      impact: ImpactRow[]
      route: CardRoute
    }
  | {
      kind: 'refused'
      question: string
      reason: RefusalReason
      detail?: string
      route: CardRoute
    }

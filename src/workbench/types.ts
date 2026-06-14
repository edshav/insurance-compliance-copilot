// src/workbench/types.ts
// Type-only imports from #/retrieval — its index re-exports pg-backed runtime;
// type imports erase, keeping this domain client-bundle-safe.
import type { PipelineStep, RefusalReason } from '#/retrieval'
import type { AuditRecord, ClauseDiff, ConformanceStatus } from '#/artifact'
import type { DiffSegment } from './text-diff'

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

/** The protocol-neutral DOMAIN answer contract: the grounded answer (or refusal)
 *  plus the compliance impact (which register clauses the cited law touches).
 *  MCP serializes this; the route projects it to AnswerCardPayload. The M3
 *  streaming agent emits this same shape as a tool-call result. */
export type AnswerResult =
  | {
      kind: 'answered'
      question: string
      answer: string
      claims: CardClaim[]
      passages: CardPassage[] // the evidence set the generator actually saw
      impact: ImpactRow[]
      artifactId: string // the register the impact rows belong to — the propose target
      route: CardRoute
    }
  | {
      kind: 'refused'
      question: string
      reason: RefusalReason
      detail?: string
      route: CardRoute
    }

/** The answer-card view-model. For M2 the card renders the domain result verbatim,
 *  so this is AnswerResult; when the card needs UI-only fields it becomes
 *  `AnswerResult & { …ui }`, filled by a route-side projection then. MCP never
 *  imports this alias — it depends on AnswerResult. */
export type AnswerCardPayload = AnswerResult

/** The streaming wire envelope: the pipeline step events plus the three terminal
 *  events. The server serializes this over SSE; the client parses it. `card`
 *  carries the whole VERIFIED AnswerResult; the stream ends with exactly one of
 *  `done` (success, always after `card`) or `error` (failure, always before
 *  `card`). Consumers MUST ignore unknown event types (forward compatibility). */
export type StreamEvent =
  | PipelineStep
  | { type: 'card'; result: AnswerResult }
  | { type: 'done' }
  | { type: 'error'; message: string }

/** One controlling-law source link on the diff card (deduped by citation). */
export type LawCitation = { citation: string; sourceUrl: string }

/** The protocol-neutral DOMAIN proposal contract = DiffCardPayload MINUS the UI
 *  word-diff. MCP serializes this; the route projects it to a DiffCardPayload. */
export type ProposalResult =
  | {
      kind: 'proposed'
      clauseRef: string
      diff: ClauseDiff // before/after (clause text + status) + citations + rationale
      citations: LawCitation[] // deduped controlling-law source links
      lawPassages: CardPassage[] // the law the proposer was grounded in
    }
  | { kind: 'no_proposal'; reason: 'unchanged' | 'invalid' }

/** The HITL diff view-model: a proposed ProposalResult plus the card's word diff. */
export type DiffCardPayload = Extract<ProposalResult, { kind: 'proposed' }> & {
  textDiff: DiffSegment[]
}

/** A parseable-but-unusable model output is a first-class outcome (the propose
 *  analog of refusal), never coerced into a fake diff. */
export type ProposeResponse =
  | DiffCardPayload
  | { kind: 'no_proposal'; reason: 'unchanged' | 'invalid' }

export type DecideRequest = { decision: 'accept' | 'reject'; diff: ClauseDiff }

export type DecideResponse = {
  decision: 'accept' | 'reject'
  applied: boolean // true only for an accept that wrote the register
  row?: {
    rowId: string
    clauseRef: string
    clauseText: string
    status: ConformanceStatus
  }
  // Present on every 200 decide (accept-applied or reject) — the just-created
  // audit entry, prepended client-side into the row's Decision history.
  audit: AuditRecord
}

/** One register row's decision history, newest first (GET /api/audit). */
export type AuditTrailResponse = { records: AuditRecord[] }

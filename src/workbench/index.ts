// Public surface for the workbench domain (#/workbench).
export type {
  AnswerCardPayload,
  AnswerResult,
  AuditTrailResponse,
  CardClaim,
  CardPassage,
  CardRoute,
  DecideRequest,
  DecideResponse,
  DiffCardPayload,
  ImpactMatch,
  ImpactRow,
  LawCitation,
  ProposalResult,
  ProposeResponse,
} from './types'
// Re-exported so components import one domain for all card-rendering types.
export type { AuditRecord, ClauseDiff, ConformanceStatus } from '#/artifact'
export type { DiffSegment } from './text-diff'
export { matchImpact } from './impact'
export { assemblePayload, buildAnswerResult } from './assemble'
export { wordDiff } from './text-diff'
export {
  assembleDiffPayload,
  buildProposalResult,
  toDiffCard,
} from './assemble-diff'
export { BindingDiffProposer } from './propose/binding'
export { FakeDiffProposer } from './propose/fake'
export type { DiffProposer, ProposeContext, RawProposal } from './propose/types'

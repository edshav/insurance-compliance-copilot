// Public surface for the workbench domain (#/workbench).
export type {
  AnswerCardPayload,
  CardClaim,
  CardPassage,
  CardRoute,
  ImpactMatch,
  ImpactRow,
} from './types'
// Re-exported so components import one domain for all card-rendering types.
export type { ConformanceStatus } from '#/artifact'
export { matchImpact } from './impact'
export { assemblePayload } from './assemble'

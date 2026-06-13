// Public surface for the evals domain (#/evals). Pure + module-eval-safe (D11):
// the node:fs loaders and the CLI entry are intentionally NOT re-exported here.
export {
  bootstrapQuestionSchema,
  captureMetaSchema,
  capturedTraceSchema,
  expectedFactSchema,
  failureModeSchema,
  goldenCategorySchema,
  goldenItemSchema,
  goldenSetFileSchema,
  labelsFileSchema,
  noAnswerItemSchema,
  questionCategorySchema,
  reportSourceSchema,
  severitySchema,
  traceLabelSchema,
} from './schema'
export type {
  BootstrapQuestion,
  CaptureMeta,
  CapturedTrace,
  ExpectedFact,
  FailureMode,
  GoldenCategory,
  GoldenItem,
  GoldenSetFile,
  LabelsFile,
  NoAnswerItem,
  QuestionCategory,
  ReportSource,
  TraceLabel,
} from './schema'
export { captureTraces } from './capture'
export {
  DEFAULT_THRESHOLDS,
  canonicalCitation,
  isCitationWithin,
  scoreCitationSpan,
  scoreCitationAccuracy,
  scoreFactFaithfulness,
  scoreSemanticFaithfulness,
  classifyRefusal,
  scoreRetrieval,
  scoreGoldenSet,
} from './score'
export { FakeJudge } from './judge'
export type {
  MetricScore,
  EvalClaim,
  EvalPassage,
  RefusalOutcome,
  ItemScore,
  Scorecard,
  ScoreDeps,
} from './score'
export type { Judge } from './judge'
export type { GoldenOutput } from './schema'

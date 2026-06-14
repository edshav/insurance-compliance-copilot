// Public surface for the retrieval domain (#/retrieval).
export type { AiRunner, AiGatewayOptions } from './ai-binding'
export { withGateway } from './ai-binding'
export type { Embedder, EmbedMode } from './embedder/types'
export { FakeEmbedder } from './embedder/fake'
export { WorkersAiEmbedder, parseEmbeddings } from './embedder/workers-ai'
export { BindingEmbedder } from './embedder/binding'

export type { RetrievedChunk, SearchHit, EmbeddedVectors } from './store/types'
export { createPool } from './store/client'
export { migrate } from './store/migrate'
export {
  upsertChunks,
  upsertEmbeddings,
  denseSearch,
  sparseSearch,
  chunksByCitation,
} from './store/chunk-store'
export type {
  ApplyDiffResult,
  RecordDecisionInput,
  RecordDecisionResult,
} from './store/register-store'
export {
  applyAcceptedDiff,
  loadAuditTrail,
  loadRegister,
  loadRow,
  recordDecision,
  seedRegister,
} from './store/register-store'

export { loadChunks, indexCorpus, indexCorpusNaive } from './index-corpus'

export type { Reranker, RerankResult } from './reranker/types'
export { FakeReranker } from './reranker/fake'
export { WorkersAiReranker, parseRerank } from './reranker/workers-ai'
export { BindingReranker } from './reranker/binding'

export type {
  ArmName,
  RankedArm,
  FusedCandidate,
  FusedHit,
} from './retrieve/rrf'
export { reciprocalRankFusion } from './retrieve/rrf'
export type { RetrieveParams } from './retrieve/params'
export { DEFAULT_PARAMS } from './retrieve/params'
export type { RetrieveDeps } from './retrieve/retrieve'
export { retrieve } from './retrieve/retrieve'
export {
  naiveEmbedderId,
  naiveHitsToFused,
  naiveRetrieve,
} from './retrieve/naive'

export type {
  CitedPassage,
  GenerationContext,
  RawClaim,
  RawGeneration,
  Generator,
  GroundedClaim,
  GroundedAnswer,
  RefusalReason,
  GenerateParams,
} from './generate/types'
export { DEFAULT_GENERATE_PARAMS } from './generate/types'
export { FakeGenerator } from './generate/fake'
export {
  WorkersAiGenerator,
  parseGeneration,
  buildMessages,
} from './generate/workers-ai'
export { BindingGenerator } from './generate/binding'
export { verifyClaims } from './generate/verify'
export { generateAnswer, toCitedPassages } from './generate/generate'
export type { GenerateDeps } from './generate/generate'

export type { Complexity, RouteDecision } from './loop/router'
export { classifyComplexity } from './loop/router'
export type { LoopParams } from './loop/params'
export { DEFAULT_LOOP_PARAMS } from './loop/params'
export type {
  LoopPlan,
  SufficiencyVerdict,
  LoopReasoner,
} from './loop/reasoner/types'
export { FakeLoopReasoner } from './loop/reasoner/fake'
export type { FakeReasonerMode } from './loop/reasoner/fake'
export {
  WorkersAiLoopReasoner,
  parsePlan,
  parseAssess,
} from './loop/reasoner/workers-ai'
export { BindingLoopReasoner } from './loop/reasoner/binding'
export type { AgenticDeps, AgenticResult } from './loop/orchestrate'
export { answerQuestion } from './loop/orchestrate'
export type { PipelineStep, StepEmitter } from './events'

export { nodePool } from './store/client'
export {
  selectEmbedder,
  selectReranker,
  selectGenerator,
  selectLoopReasoner,
} from './providers'

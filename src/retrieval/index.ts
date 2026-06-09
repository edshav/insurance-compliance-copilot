// Public surface for the retrieval domain (#/retrieval).
export type { Embedder, EmbedMode } from './embedder/types'
export { FakeEmbedder } from './embedder/fake'
export { WorkersAiEmbedder, parseEmbeddings } from './embedder/workers-ai'

export type { RetrievedChunk, SearchHit, EmbeddedVectors } from './store/types'
export { createPool } from './store/client'
export { migrate } from './store/migrate'
export { upsertChunks, denseSearch, sparseSearch } from './store/chunk-store'

export { loadChunks, indexCorpus } from './index-corpus'

export type { Reranker, RerankResult } from './reranker/types'
export { FakeReranker } from './reranker/fake'
export { WorkersAiReranker, parseRerank } from './reranker/workers-ai'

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
export { verifyClaims } from './generate/verify'
export { generateAnswer } from './generate/generate'
export type { GenerateDeps } from './generate/generate'

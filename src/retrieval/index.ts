// Public surface for the retrieval domain (#/retrieval).
export type { Embedder, EmbedMode } from './embedder/types'
export { FakeEmbedder } from './embedder/fake'
export { WorkersAiEmbedder, parseEmbeddings } from './embedder/workers-ai'

export type { RetrievedChunk, SearchHit, EmbeddedVectors } from './store/types'
export { createPool } from './store/client'
export { migrate } from './store/migrate'
export { upsertChunks, denseSearch, sparseSearch } from './store/chunk-store'

export { loadChunks, indexCorpus } from './index-corpus'

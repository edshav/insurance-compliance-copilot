import { FakeEmbedder } from './embedder/fake'
import { WorkersAiEmbedder } from './embedder/workers-ai'
import type { Embedder } from './embedder/types'
import { FakeReranker } from './reranker/fake'
import { WorkersAiReranker } from './reranker/workers-ai'
import type { Reranker } from './reranker/types'

/** Fake when EMBEDDER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectEmbedder(): Embedder {
  if (process.env.EMBEDDER === 'fake') return new FakeEmbedder()
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real embeddings, or EMBEDDER=fake.',
    )
  }
  return new WorkersAiEmbedder({ accountId, apiToken })
}

/** Fake when RERANKER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectReranker(): Reranker {
  if (process.env.RERANKER === 'fake') return new FakeReranker()
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real reranking, or RERANKER=fake.',
    )
  }
  return new WorkersAiReranker({ accountId, apiToken })
}

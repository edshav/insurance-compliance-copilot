import { FakeEmbedder } from './embedder/fake'
import { WorkersAiEmbedder } from './embedder/workers-ai'
import type { Embedder } from './embedder/types'
import { FakeReranker } from './reranker/fake'
import { WorkersAiReranker } from './reranker/workers-ai'
import type { Reranker } from './reranker/types'
import { FakeGenerator } from './generate/fake'
import { WorkersAiGenerator } from './generate/workers-ai'
import type { Generator } from './generate/types'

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

/** Fake when GENERATOR=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectGenerator(): Generator {
  if (process.env.GENERATOR === 'fake') return new FakeGenerator()
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real generation, or GENERATOR=fake.',
    )
  }
  return new WorkersAiGenerator({ accountId, apiToken })
}

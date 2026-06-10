import { FakeEmbedder } from './embedder/fake'
import { WorkersAiEmbedder } from './embedder/workers-ai'
import type { Embedder } from './embedder/types'
import { FakeReranker } from './reranker/fake'
import { WorkersAiReranker } from './reranker/workers-ai'
import type { Reranker } from './reranker/types'
import { FakeGenerator } from './generate/fake'
import { WorkersAiGenerator } from './generate/workers-ai'
import type { Generator } from './generate/types'
import { FakeLoopReasoner } from './loop/reasoner/fake'
import { WorkersAiLoopReasoner } from './loop/reasoner/workers-ai'
import type { LoopReasoner } from './loop/reasoner/types'

/** Read the shared Cloudflare creds or throw a `<purpose>`/`<fakeEnv>=fake`
 *  message. Single-sourced so the three selectors below don't each re-implement
 *  the read-and-throw. */
function cloudflareCreds(
  purpose: string,
  fakeEnv: string,
): { accountId: string; apiToken: string } {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      `Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real ${purpose}, or ${fakeEnv}=fake.`,
    )
  }
  return { accountId, apiToken }
}

/** Fake when EMBEDDER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectEmbedder(): Embedder {
  if (process.env.EMBEDDER === 'fake') return new FakeEmbedder()
  return new WorkersAiEmbedder(cloudflareCreds('embeddings', 'EMBEDDER'))
}

/** Fake when RERANKER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectReranker(): Reranker {
  if (process.env.RERANKER === 'fake') return new FakeReranker()
  return new WorkersAiReranker(cloudflareCreds('reranking', 'RERANKER'))
}

/** Fake when GENERATOR=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectGenerator(): Generator {
  if (process.env.GENERATOR === 'fake') return new FakeGenerator()
  return new WorkersAiGenerator(cloudflareCreds('generation', 'GENERATOR'))
}

/** Fake when LOOP_REASONER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectLoopReasoner(): LoopReasoner {
  if (process.env.LOOP_REASONER === 'fake') return new FakeLoopReasoner()
  return new WorkersAiLoopReasoner(
    cloudflareCreds('loop reasoning', 'LOOP_REASONER'),
  )
}

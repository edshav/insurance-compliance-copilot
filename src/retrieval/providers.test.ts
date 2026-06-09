import { afterEach, describe, expect, it, vi } from 'vitest'
import { selectEmbedder, selectReranker } from './providers'

describe('selectEmbedder / selectReranker', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('returns the fake embedder when EMBEDDER=fake', () => {
    vi.stubEnv('EMBEDDER', 'fake')
    expect(selectEmbedder().id).toBe('fake')
  })

  it('returns the fake reranker when RERANKER=fake', () => {
    vi.stubEnv('RERANKER', 'fake')
    expect(selectReranker().id).toBe('fake-reranker')
  })

  it('builds the Workers AI reranker from CLOUDFLARE_* env', () => {
    vi.stubEnv('RERANKER', '')
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acct')
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'tok')
    expect(selectReranker().id).toBe('@cf/baai/bge-reranker-base')
  })

  it('throws when creds are missing and not fake', () => {
    vi.stubEnv('RERANKER', '')
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '')
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '')
    expect(() => selectReranker()).toThrow(/CLOUDFLARE_ACCOUNT_ID/)
  })
})

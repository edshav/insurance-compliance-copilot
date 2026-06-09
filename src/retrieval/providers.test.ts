import { afterEach, describe, expect, it, vi } from 'vitest'
import { selectEmbedder, selectGenerator, selectReranker } from './providers'

describe('selectEmbedder / selectReranker / selectGenerator', () => {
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

  it('returns the fake generator when GENERATOR=fake', () => {
    vi.stubEnv('GENERATOR', 'fake')
    expect(selectGenerator().id).toBe('fake-generator')
  })

  it('builds the Workers AI generator from CLOUDFLARE_* env', () => {
    vi.stubEnv('GENERATOR', '')
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acct')
    vi.stubEnv('CLOUDFLARE_API_TOKEN', 'tok')
    expect(selectGenerator().id).toBe('@cf/meta/llama-3.1-8b-instruct')
  })

  it('throws when generator creds are missing and not fake', () => {
    vi.stubEnv('GENERATOR', '')
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '')
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '')
    expect(() => selectGenerator()).toThrow(/GENERATOR=fake/)
  })
})

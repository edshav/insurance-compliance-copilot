import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkersAiReranker, parseRerank } from './workers-ai'

describe('parseRerank', () => {
  it('reads the wrapped REST shape: result.response', () => {
    const out = parseRerank({
      result: {
        response: [
          { id: 1, score: 0.95 },
          { id: 0, score: 0.88 },
        ],
      },
    })
    expect(out).toEqual([
      { index: 1, score: 0.95 },
      { index: 0, score: 0.88 },
    ])
  })

  it('reads the bare shape: response', () => {
    const out = parseRerank({ response: [{ id: 0, score: 0.5 }] })
    expect(out).toEqual([{ index: 0, score: 0.5 }])
  })

  it('throws when no results are present', () => {
    expect(() => parseRerank({})).toThrow(/no results/i)
  })
})

describe('WorkersAiReranker', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('POSTs query + contexts and maps ids back to indices', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({
        result: {
          response: [
            { id: 1, score: 0.9 },
            { id: 0, score: 0.1 },
          ],
        },
      }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const r = new WorkersAiReranker({ accountId: 'acct', apiToken: 'tok' })
    const out = await r.rerank('q', ['doc a', 'doc b'], 2)

    expect(out).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.1 },
    ])
    expect(r.id).toBe('@cf/baai/bge-reranker-base')
    const call = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit & { headers: Record<string, string>; body: string },
    ]
    const [url, init] = call
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/baai/bge-reranker-base',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).toEqual({
      query: 'q',
      contexts: [{ text: 'doc a' }, { text: 'doc b' }],
      top_k: 2,
    })
  })

  it('omits top_k when not given', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ response: [{ id: 0, score: 1 }] }),
    }))
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiReranker({ accountId: 'acct', apiToken: 'tok' })
    await r.rerank('q', ['only doc'])
    const call = fetchMock.mock.calls[0] as unknown as [
      string,
      { body: string },
    ]
    expect(JSON.parse(call[1].body)).toEqual({
      query: 'q',
      contexts: [{ text: 'only doc' }],
    })
  })

  it('throws on a non-OK response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 401, text: async () => 'nope' })),
    )
    const r = new WorkersAiReranker({ accountId: 'acct', apiToken: 'tok' })
    await expect(r.rerank('q', ['d'])).rejects.toThrow(/401/)
  })
})

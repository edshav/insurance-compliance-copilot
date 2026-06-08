import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkersAiEmbedder, parseEmbeddings } from './workers-ai'

describe('parseEmbeddings', () => {
  it('reads the wrapped REST shape: result.data = number[][]', () => {
    const out = parseEmbeddings({
      result: {
        data: [
          [1, 2],
          [3, 4],
        ],
      },
    })
    expect(out).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('reads the bare shape: data = [{ embedding }]', () => {
    const out = parseEmbeddings({
      data: [{ embedding: [1, 2] }, { embedding: [3, 4] }],
    })
    expect(out).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('throws when no embeddings are present', () => {
    expect(() => parseEmbeddings({})).toThrow(/no embeddings/i)
  })
})

describe('WorkersAiEmbedder', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('POSTs to the model endpoint with a bearer token and returns vectors', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ result: { data: [[0.1, 0.2]] } }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const e = new WorkersAiEmbedder({ accountId: 'acct', apiToken: 'tok' })
    const out = await e.embed(['hello'], 'document')

    expect(out).toEqual([[0.1, 0.2]])
    expect(e.id).toBe('@cf/baai/bge-m3')
    expect(e.dim).toBe(1024)
    const call = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit & { headers: Record<string, string>; body: string },
    ]
    const [url, init] = call
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/baai/bge-m3',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).toEqual({ text: ['hello'] })
  })

  it('throws on a non-OK response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 401, text: async () => 'nope' })),
    )
    const e = new WorkersAiEmbedder({ accountId: 'acct', apiToken: 'tok' })
    await expect(e.embed(['hi'], 'document')).rejects.toThrow(/401/)
  })
})

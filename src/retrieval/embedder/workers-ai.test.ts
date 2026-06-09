import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkersAiEmbedder, parseEmbeddings, planBatches } from './workers-ai'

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

describe('planBatches', () => {
  // 1 token per char keeps the budget math obvious in these cases.
  const est = (s: string) => s.length

  it('keeps everything in one batch when under budget', () => {
    expect(planBatches(['ab', 'cd'], 100, 100, est)).toEqual([['ab', 'cd']])
  })

  it('splits when the token budget is exceeded, preserving order and completeness', () => {
    const out = planBatches(['aa', 'bb', 'cc'], 4, 100, est)
    expect(out).toEqual([['aa', 'bb'], ['cc']])
    expect(out.flat()).toEqual(['aa', 'bb', 'cc'])
  })

  it('respects the max inputs-per-batch cap', () => {
    expect(planBatches(['a', 'b', 'c'], 1000, 2, est)).toEqual([
      ['a', 'b'],
      ['c'],
    ])
  })

  it('gives an oversized single input its own batch instead of dropping it', () => {
    const out = planBatches(['ok', 'waytoolong', 'ok2'], 3, 100, est)
    expect(out.flat()).toEqual(['ok', 'waytoolong', 'ok2'])
    expect(out).toContainEqual(['waytoolong'])
  })

  it('returns no batches for empty input', () => {
    expect(planBatches([], 10, 10, est)).toEqual([])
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

  it('splits a large set across multiple requests and concatenates vectors in input order', async () => {
    const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body) as { text: string[] }
      // Echo a 1-d vector per input so order/concatenation is verifiable.
      return {
        ok: true,
        json: async () => ({
          result: { data: body.text.map((t) => [t.length]) },
        }),
      }
    })
    vi.stubGlobal('fetch', fetchMock)

    // Budget 10 est-tokens/request; each input is 20 chars → 5 est-tokens → 2 per batch.
    const e = new WorkersAiEmbedder({
      accountId: 'acct',
      apiToken: 'tok',
      maxBatchTokens: 10,
    })
    const texts = ['a'.repeat(20), 'b'.repeat(20), 'c'.repeat(20)]
    const out = await e.embed(texts, 'document')

    expect(out).toEqual([[20], [20], [20]])
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1)
    const sent = fetchMock.mock.calls.flatMap(
      (c) => JSON.parse((c[1] as { body: string }).body).text as string[],
    )
    expect(sent).toEqual(texts)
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

// src/retrieval/generate/workers-ai.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GenerationContext } from './types'
import {
  WorkersAiGenerator,
  buildMessages,
  parseGeneration,
} from './workers-ai'

const ctx: GenerationContext = {
  query: 'When must an insurer acknowledge a claim?',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'The insurer shall respond within fifteen calendar days.',
      rerankScore: 0.9,
      sourceUrl: 'https://law.test/c1',
    },
  ],
}
const okClaims = {
  refused: false,
  claims: [
    {
      text: 'Respond within 15 days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'within fifteen calendar days',
    },
  ],
}

function mockOnce(value: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => value,
    text: async () => JSON.stringify(value),
  }
}

describe('parseGeneration', () => {
  it('reads result.response as an object', () => {
    expect(parseGeneration({ result: { response: okClaims } })).toEqual(
      okClaims,
    )
  })
  it('reads result.response as a JSON string', () => {
    expect(
      parseGeneration({ result: { response: JSON.stringify(okClaims) } }),
    ).toEqual(okClaims)
  })
  it('normalizes a refusal', () => {
    expect(
      parseGeneration({
        result: { response: { refused: true, reason: 'no support' } },
      }),
    ).toEqual({ refused: true, reason: 'no support' })
  })
  it('defaults a missing refused field to an answer', () => {
    expect(
      parseGeneration({ result: { response: { claims: okClaims.claims } } }),
    ).toEqual(okClaims)
  })
  it('tolerates content-empty claim fields at parse (verifyClaims, not the schema, is the arbiter)', () => {
    // json_object lets the model emit a claim with an empty quote; the parse
    // schema must not crash on it — verifyClaims drops empty/unlocatable quotes
    // downstream. A .min(1) here turned a droppable claim into a fatal throw.
    const withEmpty = {
      refused: false,
      claims: [{ text: '', citation: '', quote: '' }],
    }
    expect(parseGeneration({ result: { response: withEmpty } })).toEqual(
      withEmpty,
    )
  })
  it('coerces a null claim field to empty (json_object can emit null) rather than throwing', () => {
    const withNull = {
      refused: false,
      claims: [{ text: 'x', citation: 'y', quote: null }],
    }
    expect(parseGeneration({ result: { response: withNull } })).toEqual({
      refused: false,
      claims: [{ text: 'x', citation: 'y', quote: '' }],
    })
  })
  it('drops to an empty claim when a claim element is not an object', () => {
    const bad = { refused: false, claims: ['not a claim object'] }
    expect(parseGeneration({ result: { response: bad } })).toEqual({
      refused: false,
      claims: [{ text: '', citation: '', quote: '' }],
    })
  })
  it('normalizes a null refusal reason to "unspecified"', () => {
    expect(
      parseGeneration({
        result: { response: { refused: true, reason: null } },
      }),
    ).toEqual({ refused: true, reason: 'unspecified' })
  })
  it('throws when there is no content', () => {
    expect(() => parseGeneration({})).toThrow(/no content/i)
  })
  it('throws when the response is explicitly null', () => {
    expect(() => parseGeneration({ result: { response: null } })).toThrow(
      /no content/i,
    )
  })
  it('normalizes an empty-string refusal reason to "unspecified"', () => {
    expect(
      parseGeneration({ result: { response: { refused: true, reason: '' } } }),
    ).toEqual({ refused: true, reason: 'unspecified' })
  })
  it('wraps a malformed JSON string in a domain error (not a raw SyntaxError)', () => {
    expect(() =>
      parseGeneration({ result: { response: 'not json {{' } }),
    ).toThrow(/workers ai generation response was not valid json/i)
  })
})

describe('buildMessages', () => {
  it('includes a two-shot answer + refusal exemplar before the real turn', () => {
    const msgs = buildMessages(ctx)
    const assistantTurns = msgs.filter((m) => m.role === 'assistant')
    expect(assistantTurns).toHaveLength(2)
    // answer exemplar demonstrates the real {text, citation, quote} claim shape
    expect(
      assistantTurns.some(
        (m) =>
          m.content.includes('"quote"') && m.content.includes('"citation"'),
      ),
    ).toBe(true)
    // refusal exemplar demonstrates the refuse shape
    expect(
      assistantTurns.some((m) => m.content.includes('"refused":true')),
    ).toBe(true)
    // the caller's real question is the final turn
    expect(msgs.at(-1)?.role).toBe('user')
    expect(msgs.at(-1)?.content).toContain('When must an insurer acknowledge')
  })
})

describe('WorkersAiGenerator', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('POSTs messages + json_object response_format and returns parsed claims', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: okClaims } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    const out = await g.generate(ctx)
    expect(out).toEqual(okClaims)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ]
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/meta/llama-3.1-8b-instruct-fast',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    const body = JSON.parse(init.body)
    expect(body.response_format.type).toBe('json_object')
    expect(body.response_format.json_schema).toBeUndefined()
    expect(body.max_tokens).toBe(2048)
    expect(body.temperature).toBe(0.1)
    expect(Array.isArray(body.messages)).toBe(true)
    expect(JSON.stringify(body.messages)).toContain('10 CCR § 2695.5(e)(1)')
  })

  it('repairs once: retries after malformed output, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockOnce({ result: { response: 'not json {{' } }))
      .mockResolvedValueOnce(mockOnce({ result: { response: okClaims } }))
    vi.stubGlobal('fetch', fetchMock)
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    expect(await g.generate(ctx)).toEqual(okClaims)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws after persistent malformed output (two attempts)', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: 'still not json {{' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    await expect(g.generate(ctx)).rejects.toThrow(/unparseable/i)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws on a non-OK response (operational failure, not a refusal)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockOnce('nope', false, 500)),
    )
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    await expect(g.generate(ctx)).rejects.toThrow(/500/)
  })
})

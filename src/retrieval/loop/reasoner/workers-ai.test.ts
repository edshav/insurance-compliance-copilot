// src/retrieval/loop/reasoner/workers-ai.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkersAiLoopReasoner, parseAssess, parsePlan } from './workers-ai'

const okPlan = { queries: ['first sub-query', 'second sub-query'] }
const okAssess = { sufficient: false, followups: ['retrieve 2695.2'] }

function mockOnce(value: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => value,
    text: async () => JSON.stringify(value),
  }
}

describe('parsePlan', () => {
  it('reads result.response as an object', () => {
    expect(parsePlan({ result: { response: okPlan } })).toEqual(okPlan)
  })
  it('reads result.response as a JSON string', () => {
    expect(parsePlan({ result: { response: JSON.stringify(okPlan) } })).toEqual(
      okPlan,
    )
  })
  it('defaults a missing queries field to an empty plan', () => {
    expect(parsePlan({ result: { response: {} } })).toEqual({ queries: [] })
  })
  it('throws when there is no content', () => {
    expect(() => parsePlan({})).toThrow(/no content/i)
  })
  it('wraps a malformed JSON string in a domain error', () => {
    expect(() => parsePlan({ result: { response: 'not json {{' } })).toThrow(
      /not valid json/i,
    )
  })
})

describe('parseAssess', () => {
  it('reads a verdict object', () => {
    expect(parseAssess({ result: { response: okAssess } })).toEqual(okAssess)
  })
  it('defaults missing fields to insufficient with no follow-ups', () => {
    expect(parseAssess({ result: { response: {} } })).toEqual({
      sufficient: false,
      followups: [],
    })
  })
})

describe('WorkersAiLoopReasoner', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('plan() POSTs json_schema response_format and returns parsed queries', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: okPlan } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    expect(await r.plan('a multi-part question')).toEqual(okPlan)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ]
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/meta/llama-3.1-8b-instruct-fast',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body).response_format.type).toBe('json_schema')
  })

  it('assess() returns a parsed verdict', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockOnce({ result: { response: okAssess } })),
    )
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    expect(await r.assess('q', [])).toEqual(okAssess)
  })

  it('repairs once: retries after malformed output, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockOnce({ result: { response: 'not json {{' } }))
      .mockResolvedValueOnce(mockOnce({ result: { response: okPlan } }))
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    expect(await r.plan('q')).toEqual(okPlan)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws after persistent malformed output (two attempts)', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: 'still not json {{' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    await expect(r.plan('q')).rejects.toThrow(/unparseable/i)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws on a non-OK response (operational failure, not a refusal)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockOnce('nope', false, 500)),
    )
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    await expect(r.assess('q', [])).rejects.toThrow(/500/)
  })
})

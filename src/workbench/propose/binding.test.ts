import { describe, expect, it, vi } from 'vitest'
import { BindingDiffProposer } from './binding'
import { PROPOSE_JSON_SCHEMA, REPAIR_NOTE } from './prompt'
import type { ProposeContext } from './types'

const ctx: ProposeContext = {
  clauseRef: '§1.2 Claim acknowledgement',
  clauseText: 'We acknowledge a claim within 20 calendar days.',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'no event more than fifteen (15) calendar days',
      sourceUrl: 'https://law.test/c1',
    },
  ],
}

const goodResponse = {
  response: {
    revisedClauseText: 'We acknowledge a claim within 15 calendar days.',
    rationale: 'The regulation allows at most 15 calendar days.',
  },
}

describe('BindingDiffProposer', () => {
  it('parses a structured response and sends the json_schema response format', async () => {
    const run = vi.fn().mockResolvedValue(goodResponse)
    const p = new BindingDiffProposer({ run })
    const out = await p.propose(ctx)
    expect(out).toEqual(goodResponse.response)
    expect(run).toHaveBeenCalledWith(
      '@cf/meta/llama-3.1-8b-instruct-fast',
      expect.objectContaining({
        response_format: {
          type: 'json_schema',
          json_schema: PROPOSE_JSON_SCHEMA,
        },
      }),
    )
  })

  it('retries once with the repair note on unparseable output', async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ response: 'not json {' })
      .mockResolvedValueOnce(goodResponse)
    const p = new BindingDiffProposer({ run })
    const out = await p.propose(ctx)
    expect(out).toEqual(goodResponse.response)
    expect(run).toHaveBeenCalledTimes(2)
    const retryMessages = (
      run.mock.calls[1][1] as { messages: { content: string }[] }
    ).messages
    expect(retryMessages[retryMessages.length - 1].content).toBe(REPAIR_NOTE)
  })

  it('throws after the repair attempt also fails to parse', async () => {
    const run = vi.fn().mockResolvedValue({ response: 'still not json {' })
    const p = new BindingDiffProposer({ run })
    await expect(p.propose(ctx)).rejects.toThrow(/unparseable/)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('honors a model override', () => {
    const p = new BindingDiffProposer(
      { run: vi.fn() },
      { model: '@cf/test/other' },
    )
    expect(p.id).toBe('@cf/test/other')
  })
})

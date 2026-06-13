import { describe, expect, it, vi } from 'vitest'
import { BindingLoopReasoner } from './binding'

describe('BindingLoopReasoner', () => {
  it('plan: sends the plan schema and parses queries', async () => {
    const run = vi.fn().mockResolvedValue({ response: { queries: ['a', 'b'] } })
    const r = new BindingLoopReasoner({ run })
    const plan = await r.plan('compare a and b')
    expect(plan).toEqual({ queries: ['a', 'b'] })
    const [model, inputs] = run.mock.calls[0]
    expect(model).toBe('@cf/meta/llama-3.1-8b-instruct-fast')
    expect(inputs).toMatchObject({
      response_format: { type: 'json_schema' },
      max_tokens: 512,
    })
  })

  it('assess: renders passages into the prompt and parses the verdict', async () => {
    const run = vi
      .fn()
      .mockResolvedValue({ response: { sufficient: false, followups: ['f'] } })
    const r = new BindingLoopReasoner({ run })
    const verdict = await r.assess('q', [
      {
        chunkId: 'c1',
        citation: '10 CCR § 2695.5(e)',
        heading: null,
        text: 'passage text',
        rerankScore: 1,
        sourceUrl: 'https://law.test/c1',
      },
    ])
    expect(verdict).toEqual({ sufficient: false, followups: ['f'] })
    const messages = (
      run.mock.calls[0][1] as { messages: { content: string }[] }
    ).messages
    expect(messages.at(-1)?.content).toContain('passage text')
  })

  it('retries once then throws on persistently unparseable output', async () => {
    const run = vi.fn().mockResolvedValue({ response: 'nope' })
    const r = new BindingLoopReasoner({ run })
    await expect(r.plan('q')).rejects.toThrow(/unparseable/)
    expect(run).toHaveBeenCalledTimes(2)
  })
})

import { describe, expect, it, vi } from 'vitest'
import { BindingGenerator } from './binding'
import type { GenerationContext } from './types'

const ctx: GenerationContext = {
  query: 'q',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)',
      heading: null,
      text: 'the insurer shall acknowledge notice of claim within fifteen days',
      rerankScore: 1,
      sourceUrl: 'https://law.test/c1',
    },
  ],
}

const goodResponse = {
  response: {
    refused: false,
    claims: [
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)',
        quote: 'acknowledge notice of claim within fifteen days',
      },
    ],
  },
}

describe('BindingGenerator', () => {
  it('parses a structured bare response and sends the json_schema format', async () => {
    const run = vi.fn().mockResolvedValue(goodResponse)
    const g = new BindingGenerator({ run })
    const out = await g.generate(ctx)
    expect(out).toEqual({
      refused: false,
      claims: goodResponse.response.claims,
    })
    const [model, inputs] = run.mock.calls[0]
    expect(model).toBe('@cf/meta/llama-3.1-8b-instruct-fast')
    expect(inputs).toMatchObject({
      response_format: { type: 'json_schema' },
      max_tokens: 2048,
      temperature: 0.1,
    })
  })

  it('retries once with a repair note on unparseable output', async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ response: 'not json' })
      .mockResolvedValueOnce(goodResponse)
    const g = new BindingGenerator({ run })
    const out = await g.generate(ctx)
    expect(out.refused).toBe(false)
    expect(run).toHaveBeenCalledTimes(2)
    const secondMessages = (
      run.mock.calls[1][1] as { messages: { content: string }[] }
    ).messages
    expect(secondMessages.at(-1)?.content).toMatch(/not valid JSON/)
  })

  it('throws after two unparseable attempts', async () => {
    const run = vi.fn().mockResolvedValue({ response: 'still not json' })
    const g = new BindingGenerator({ run })
    await expect(g.generate(ctx)).rejects.toThrow(/unparseable/)
    expect(run).toHaveBeenCalledTimes(2)
  })
})

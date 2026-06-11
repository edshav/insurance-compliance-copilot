import { describe, expect, it, vi } from 'vitest'
import { BindingReranker } from './binding'

describe('BindingReranker', () => {
  it('runs the default model and parses the bare {response} shape', async () => {
    const run = vi.fn().mockResolvedValue({
      response: [
        { id: 1, score: 0.9 },
        { id: 0, score: 0.2 },
      ],
    })
    const r = new BindingReranker({ run })
    const out = await r.rerank('q', ['a', 'b'], 2)
    expect(run).toHaveBeenCalledWith('@cf/baai/bge-reranker-base', {
      query: 'q',
      contexts: [{ text: 'a' }, { text: 'b' }],
      top_k: 2,
    })
    expect(out).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.2 },
    ])
  })

  it('omits top_k when topN is not given', async () => {
    const run = vi.fn().mockResolvedValue({ response: [] })
    await new BindingReranker({ run }).rerank('q', ['a'])
    expect(run).toHaveBeenCalledWith('@cf/baai/bge-reranker-base', {
      query: 'q',
      contexts: [{ text: 'a' }],
    })
  })

  it('throws when the binding returns no results', async () => {
    const r = new BindingReranker({ run: vi.fn().mockResolvedValue({}) })
    await expect(r.rerank('q', ['a'])).rejects.toThrow(/no results/)
  })
})

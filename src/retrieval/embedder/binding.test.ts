import { describe, expect, it, vi } from 'vitest'
import { BindingEmbedder } from './binding'

describe('BindingEmbedder', () => {
  it('runs the default model via the binding and parses the bare {data} shape', async () => {
    const run = vi.fn().mockResolvedValue({ data: [[0.1, 0.2]] })
    const e = new BindingEmbedder({ run })
    const vecs = await e.embed(['q'], 'query')
    expect(run).toHaveBeenCalledWith('@cf/baai/bge-m3', { text: ['q'] })
    expect(vecs).toEqual([[0.1, 0.2]])
    expect(e.id).toBe('@cf/baai/bge-m3')
    expect(e.dim).toBe(1024)
  })

  it('throws when the binding returns no embeddings', async () => {
    const e = new BindingEmbedder({ run: vi.fn().mockResolvedValue({}) })
    await expect(e.embed(['q'], 'query')).rejects.toThrow(/no embeddings/)
  })
})

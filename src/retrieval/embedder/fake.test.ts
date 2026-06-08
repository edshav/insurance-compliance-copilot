import { describe, expect, it } from 'vitest'
import { FakeEmbedder } from './fake'

describe('FakeEmbedder', () => {
  it('is deterministic: same text → same vector', async () => {
    const e = new FakeEmbedder()
    const [a] = await e.embed(['proof of loss'], 'document')
    const [b] = await e.embed(['proof of loss'], 'document')
    expect(a).toEqual(b)
  })

  it('ignores mode: query and document vectors of the same text match', async () => {
    const e = new FakeEmbedder()
    const [doc] = await e.embed(['claim denial'], 'document')
    const [query] = await e.embed(['claim denial'], 'query')
    expect(query).toEqual(doc)
  })

  it('different text → different vector', async () => {
    const e = new FakeEmbedder()
    const [a] = await e.embed(['arson'], 'document')
    const [b] = await e.embed(['premium'], 'document')
    expect(a).not.toEqual(b)
  })

  it('returns unit-normalized vectors of the configured dimension', async () => {
    const e = new FakeEmbedder(1024)
    const [v] = await e.embed(['anything'], 'document')
    expect(v).toHaveLength(1024)
    const norm = Math.hypot(...v)
    expect(norm).toBeCloseTo(1, 5)
  })

  it('exposes id and dim', () => {
    const e = new FakeEmbedder(8)
    expect(e.id).toBe('fake')
    expect(e.dim).toBe(8)
  })
})

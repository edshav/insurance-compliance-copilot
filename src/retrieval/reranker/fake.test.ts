import { describe, expect, it } from 'vitest'
import { FakeReranker } from './fake'

describe('FakeReranker', () => {
  const r = new FakeReranker()

  it('ranks the document with the most query-term overlap first', async () => {
    const out = await r.rerank('prompt fair settlement', [
      'a complete claim file', // 0 overlap
      'prompt fair and equitable settlement', // 3 overlap
      'a prompt response', // 1 overlap
    ])
    expect(out.map((o) => o.index)).toEqual([1, 2, 0])
    expect(out[0].score).toBe(3)
  })

  it('is deterministic — identical inputs give identical order', async () => {
    const docs = [
      'settlement of the claim',
      'denial of a claim',
      'prompt settlement',
    ]
    const a = await r.rerank('prompt settlement', docs)
    const b = await r.rerank('prompt settlement', docs)
    expect(a).toEqual(b)
  })

  it('breaks ties by input index (stable)', async () => {
    const out = await r.rerank('claim', ['the claim', 'a claim'])
    expect(out.map((o) => o.score)).toEqual([1, 1])
    expect(out.map((o) => o.index)).toEqual([0, 1])
  })

  it('returns the top-N highest-scored documents', async () => {
    const out = await r.rerank(
      'prompt settlement',
      [
        'a prompt and timely settlement', // 2: prompt, settlement
        'prompt response', // 1: prompt
        'settlement offer', // 1: settlement
      ],
      2,
    )
    expect(out).toHaveLength(2)
    expect(out[0]).toEqual({ index: 0, score: 2 })
    expect(out.map((o) => o.index)).toEqual([0, 1])
  })

  it('returns an empty array for empty documents', async () => {
    await expect(r.rerank('claim', [])).resolves.toEqual([])
  })

  it('exposes a stable id', () => {
    expect(r.id).toBe('fake-reranker')
  })
})

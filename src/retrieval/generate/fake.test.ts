// src/retrieval/generate/fake.test.ts
import { describe, expect, it } from 'vitest'
import type { GenerationContext } from './types'
import { FakeGenerator } from './fake'

const ctx: GenerationContext = {
  query: 'When must an insurer acknowledge a claim?',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'Upon receiving a communication the insurer shall respond within fifteen calendar days.',
      rerankScore: 0.9,
      sourceUrl: 'https://law.test/c1',
    },
  ],
}

describe('FakeGenerator', () => {
  it('happy mode: emits one claim quoting a real substring of the top passage', async () => {
    const g = new FakeGenerator()
    const out = await g.generate(ctx)
    expect(out.refused).toBe(false)
    if (out.refused) return
    expect(out.claims).toHaveLength(1)
    expect(out.claims[0].citation).toBe('10 CCR § 2695.5(e)(1)')
    // the quote is a verbatim prefix of the passage text, so verifyClaims will keep it
    expect(ctx.passages[0].text).toContain(out.claims[0].quote)
  })

  it('refuse mode: returns a refusal with a reason', async () => {
    const out = await new FakeGenerator({ mode: 'refuse' }).generate(ctx)
    expect(out).toEqual({ refused: true, reason: 'fake refusal' })
  })

  it('badQuote mode: emits a claim whose quote is absent from every passage', async () => {
    const out = await new FakeGenerator({ mode: 'badQuote' }).generate(ctx)
    expect(out.refused).toBe(false)
    if (out.refused) return
    expect(ctx.passages[0].text).not.toContain(out.claims[0].quote)
  })

  it('happy mode on empty passages: refuses (nothing to quote)', async () => {
    const out = await new FakeGenerator().generate({ query: 'q', passages: [] })
    expect(out).toEqual({ refused: true, reason: 'no passages' })
  })

  it('id reflects the mode', () => {
    expect(new FakeGenerator().id).toBe('fake-generator')
  })
})

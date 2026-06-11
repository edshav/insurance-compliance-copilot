// src/retrieval/generate/generate.test.ts
import { describe, expect, it } from 'vitest'
import type { FusedHit } from '../retrieve/rrf'
import type { RetrievedChunk } from '../store/types'
import type { Generator, GenerationContext, RawGeneration } from './types'
import { FakeGenerator } from './fake'
import { generateAnswer, toCitedPassages } from './generate'

function chunk(over: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunkId: 'c1',
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.5',
    subsectionPath: ['e', '1'],
    citation: '10 CCR § 2695.5(e)(1)',
    heading: null,
    contextPrefix: '10 CCR § 2695.5; subsection (e)(1):',
    body: 'Upon receiving a communication the insurer shall respond within fifteen calendar days.',
    charCount: 84,
    source: {
      url: 'https://example.test/2695.5',
      retrievedDate: '2026-06-06',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: '1',
    },
    ...over,
  }
}
function hit(
  over: Partial<FusedHit> = {},
  chunkOver: Partial<RetrievedChunk> = {},
): FusedHit {
  return {
    chunk: chunk(chunkOver),
    rank: 1,
    rerankScore: 0.9,
    rrfScore: 0.5,
    arms: ['dense'],
    ...over,
  }
}

const QUERY = 'When must an insurer acknowledge a claim?'

describe('generateAnswer', () => {
  it('answered: verified claims, citation/chunkId from provenance, answer = joined claim texts', async () => {
    const out = await generateAnswer(QUERY, [hit()], {
      generator: new FakeGenerator(),
    })
    expect(out.kind).toBe('answered')
    if (out.kind !== 'answered') return
    expect(out.claims).toHaveLength(1)
    expect(out.claims[0].chunkId).toBe('c1')
    expect(out.claims[0].citation).toBe('10 CCR § 2695.5(e)(1)')
    expect(out.answer).toBe(out.claims.map((c) => c.text).join(' '))
  })

  it('refuses no_retrieval on empty hits without calling the generator', async () => {
    let called = false
    const spy: Generator = {
      id: 's',
      async generate() {
        called = true
        return { refused: false, claims: [] }
      },
    }
    const out = await generateAnswer(QUERY, [], { generator: spy })
    expect(out).toEqual({ kind: 'refused', reason: 'no_retrieval' })
    expect(called).toBe(false)
  })

  it('refuses below_relevance_floor when the top rerankScore is under the floor', async () => {
    const out = await generateAnswer(
      QUERY,
      [hit({ rerankScore: 0.1 })],
      { generator: new FakeGenerator() },
      { relevanceFloor: 0.5 },
    )
    expect(out).toEqual({ kind: 'refused', reason: 'below_relevance_floor' })
  })

  it('does NOT refuse on a negative top rerankScore with default params (floor is off)', async () => {
    // The real reranker emits raw logits that go negative; the default (no
    // floor) must not treat that as below-relevance, or it refuses valid hits.
    const out = await generateAnswer(QUERY, [hit({ rerankScore: -0.3 })], {
      generator: new FakeGenerator(),
    })
    expect(out.kind).toBe('answered')
  })

  it('refuses below_relevance_floor when an explicit floor is set and the top score is NaN', async () => {
    const out = await generateAnswer(
      QUERY,
      [hit({ rerankScore: Number.NaN })],
      { generator: new FakeGenerator() },
      { relevanceFloor: 0.5 },
    )
    expect(out).toEqual({ kind: 'refused', reason: 'below_relevance_floor' })
  })

  it('passes through a model refusal as model_refused', async () => {
    const out = await generateAnswer(QUERY, [hit()], {
      generator: new FakeGenerator({ mode: 'refuse' }),
    })
    expect(out).toEqual({
      kind: 'refused',
      reason: 'model_refused',
      detail: 'fake refusal',
    })
  })

  it('drop-and-keep: drops the unverifiable claim, keeps the verified one', async () => {
    const mixed: Generator = {
      id: 'mixed',
      async generate(ctx: GenerationContext): Promise<RawGeneration> {
        const top = ctx.passages[0]
        return {
          refused: false,
          claims: [
            {
              text: 'Good claim.',
              citation: top.citation,
              quote: top.text.split(/\s+/).slice(0, 8).join(' '),
            },
            {
              text: 'Bad claim.',
              citation: top.citation,
              quote: 'this text is nowhere in any passage at all',
            },
          ],
        }
      },
    }
    const out = await generateAnswer(QUERY, [hit()], { generator: mixed })
    expect(out.kind).toBe('answered')
    if (out.kind !== 'answered') return
    expect(out.claims).toHaveLength(1)
    expect(out.answer).toBe('Good claim.')
  })

  it('refuses no_verified_claims when every claim fails verification', async () => {
    const out = await generateAnswer(QUERY, [hit()], {
      generator: new FakeGenerator({ mode: 'badQuote' }),
    })
    expect(out).toEqual({ kind: 'refused', reason: 'no_verified_claims' })
  })
})

describe('toCitedPassages provenance', () => {
  it('projects sourceUrl from the chunk source', () => {
    const [p] = toCitedPassages([
      hit(
        {},
        {
          source: {
            url: 'https://law.test/c1',
            retrievedDate: '2026-06-01',
            instrument: '10 CCR',
            sectionLabel: '§ 2695.5',
            sourceDocVersion: 'v1',
          },
        },
      ),
    ])
    expect(p.sourceUrl).toBe('https://law.test/c1')
  })
})

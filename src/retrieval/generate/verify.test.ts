// src/retrieval/generate/verify.test.ts
import { describe, expect, it } from 'vitest'
import type { CitedPassage, RawClaim } from './types'
import { verifyClaims } from './verify'

function passage(over: Partial<CitedPassage> = {}): CitedPassage {
  return {
    chunkId: 'c1',
    citation: 'Cal. Ins. Code § 790.03(a)',
    heading: null,
    text: 'The insurer shall acknowledge receipt of the communication.',
    rerankScore: 1,
    sourceUrl: 'https://law.test/c1',
    ...over,
  }
}
function claim(over: Partial<RawClaim> = {}): RawClaim {
  return {
    text: 'Insurers must acknowledge receipt.',
    citation: 'Cal. Ins. Code § 790.03(a)',
    quote: 'The insurer shall acknowledge receipt',
    ...over,
  }
}

describe('verifyClaims', () => {
  it('keeps a claim whose quote is an exact substring, snapping to source casing', () => {
    const out = verifyClaims(
      [claim({ quote: 'the INSURER shall   acknowledge' })],
      [passage()],
      12,
    )
    expect(out).toHaveLength(1)
    // snapped back to the exact original substring (original casing + spacing)
    expect(out[0].quote).toBe('The insurer shall acknowledge')
    expect(out[0].chunkId).toBe('c1')
    expect(out[0].text).toBe('Insurers must acknowledge receipt.')
  })

  it('derives citation from the passage where the quote lives, overriding the model', () => {
    const passages = [
      passage(),
      passage({
        chunkId: 'c2',
        citation: '10 CCR § 2695.7(b)',
        text: 'The insurer shall deny the claim in writing.',
      }),
    ]
    // model mislabels a §2695.7 quote as §790.03(a)
    const out = verifyClaims(
      [
        claim({
          quote: 'deny the claim in writing',
          citation: 'Cal. Ins. Code § 790.03(a)',
        }),
      ],
      passages,
      12,
    )
    expect(out[0].citation).toBe('10 CCR § 2695.7(b)')
    expect(out[0].chunkId).toBe('c2')
  })

  it('drops a claim whose quote is in no passage (hallucinated)', () => {
    const out = verifyClaims(
      [claim({ quote: 'the insurer shall pay treble damages' })],
      [passage()],
      12,
    )
    expect(out).toEqual([])
  })

  it('drops a claim whose normalized quote is shorter than minQuoteChars', () => {
    const out = verifyClaims([claim({ quote: 'the' })], [passage()], 12)
    expect(out).toEqual([])
  })

  it('uses the model-asserted citation when it corroborates a matching passage', () => {
    const shared = 'the insurer shall act promptly'
    const passages = [
      passage({
        chunkId: 'lo',
        citation: '10 CCR § 2695.1',
        text: `Note: ${shared}.`,
        rerankScore: 0.1,
      }),
      passage({
        chunkId: 'hi',
        citation: '10 CCR § 2695.2',
        text: `Rule: ${shared}.`,
        rerankScore: 0.9,
      }),
    ]
    // model citation corroborates the lower-reranked passage → it wins anyway
    const out = verifyClaims(
      [claim({ quote: shared, citation: '10 CCR § 2695.1' })],
      passages,
      12,
    )
    expect(out[0].chunkId).toBe('lo')
    expect(out[0].citation).toBe('10 CCR § 2695.1')
  })

  it('drops an ambiguous claim whose quote spans passages with DIFFERENT citations the model did not assert', () => {
    const shared = 'the insurer shall act promptly'
    const passages = [
      passage({
        chunkId: 'lo',
        citation: '10 CCR § 2695.1',
        text: `Note: ${shared}.`,
        rerankScore: 0.1,
      }),
      passage({
        chunkId: 'hi',
        citation: '10 CCR § 2695.2',
        text: `Rule: ${shared}.`,
        rerankScore: 0.9,
      }),
    ]
    // citation matches neither → provenance ambiguous → refuse to guess (drop)
    const out = verifyClaims(
      [claim({ quote: shared, citation: 'no-match' })],
      passages,
      12,
    )
    expect(out).toEqual([])
  })

  it('breaks ties by rerankScore when every match shares one citation', () => {
    const shared = 'the insurer shall act promptly'
    const passages = [
      passage({
        chunkId: 'lo',
        citation: '10 CCR § 2695.1',
        text: `Note: ${shared}.`,
        rerankScore: 0.1,
      }),
      passage({
        chunkId: 'hi',
        citation: '10 CCR § 2695.1',
        text: `Rule: ${shared}.`,
        rerankScore: 0.9,
      }),
    ]
    // same citation everywhere → unambiguous; higher-reranked chunk wins
    const out = verifyClaims(
      [claim({ quote: shared, citation: 'no-match' })],
      passages,
      12,
    )
    expect(out[0].chunkId).toBe('hi')
  })

  it('matches a quote containing ASCII double-quotes against an ASCII-double-quoted passage', () => {
    const out = verifyClaims(
      [
        claim({
          quote: '"Beneficiary" means the named insured',
          citation: 'Cal. Ins. Code § 790.03(a)',
        }),
      ],
      [
        passage({
          text: 'As used here, "Beneficiary" means the named insured of the policy.',
        }),
      ],
      12,
    )
    expect(out).toHaveLength(1)
    expect(out[0].quote).toBe('"Beneficiary" means the named insured')
  })

  it('matches a quote containing smart quotes against a smart-quoted passage', () => {
    const out = verifyClaims(
      [
        claim({
          quote: '“good faith” settlement',
          citation: 'Cal. Ins. Code § 790.03(a)',
        }),
      ],
      [passage({ text: 'The “good faith” settlement duty applies.' })],
      12,
    )
    expect(out).toHaveLength(1)
    expect(out[0].quote).toBe('“good faith” settlement')
  })

  it('drops a whitespace-only quote even when minQuoteChars is 0', () => {
    const out = verifyClaims([claim({ quote: '   \n  ' })], [passage()], 0)
    expect(out).toEqual([])
  })
})

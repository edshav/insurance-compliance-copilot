// src/retrieval/generate/fake.ts
import type { Generator, GenerationContext, RawGeneration } from './types'

export type FakeMode = 'happy' | 'refuse' | 'badQuote'

/**
 * Deterministic, credential-free Generator for CI/tests — the cred-free analog
 * of FakeEmbedder/FakeReranker. It performs NO reasoning; each mode drives one
 * branch of the orchestrator:
 *  - happy:    one claim quoting a verbatim prefix of the top passage (verifiable)
 *  - refuse:   an explicit model refusal
 *  - badQuote: a claim whose quote appears in no passage (fails verification)
 */
export class FakeGenerator implements Generator {
  readonly id = 'fake-generator'
  private readonly mode: FakeMode

  constructor(opts: { mode?: FakeMode } = {}) {
    this.mode = opts.mode ?? 'happy'
  }

  async generate(ctx: GenerationContext): Promise<RawGeneration> {
    if (this.mode === 'refuse') return { refused: true, reason: 'fake refusal' }
    const top = ctx.passages[0]
    if (!top) return { refused: true, reason: 'no passages' }

    if (this.mode === 'badQuote') {
      return {
        refused: false,
        claims: [
          {
            text: 'The insurer must pay treble damages.',
            citation: top.citation,
            quote: 'the insurer shall pay treble damages within zero days',
          },
        ],
      }
    }

    // happy: quote the first 8 words of the top passage — a verbatim prefix.
    const quote = top.text.split(/\s+/).slice(0, 8).join(' ')
    return {
      refused: false,
      claims: [
        {
          text: `Per ${top.citation}, ${quote}.`,
          citation: top.citation,
          quote,
        },
      ],
    }
  }
}

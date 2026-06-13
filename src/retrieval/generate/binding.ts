// src/retrieval/generate/binding.ts
import type { AiRunner } from '../ai-binding'
import type { Generator, GenerationContext, RawGeneration } from './types'
import {
  buildMessages,
  parseGeneration,
  REPAIR_NOTE,
  RESPONSE_JSON_SCHEMA,
} from './workers-ai'
import type { WorkersAiGenResponse } from './workers-ai'

/** env.AI-binding generator (D11 cheap path in-Worker); prompts, schema, and
 *  parsing are single-sourced from the REST adapter so the two transports
 *  cannot drift. */
export class BindingGenerator implements Generator {
  readonly id: string
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/meta/llama-3.1-8b-instruct-fast'
  }

  async generate(ctx: GenerationContext): Promise<RawGeneration> {
    const base = buildMessages(ctx)
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const messages =
        attempt === 0
          ? base
          : [...base, { role: 'user' as const, content: REPAIR_NOTE }]
      const out = (await this.ai.run(this.id, {
        messages,
        response_format: {
          type: 'json_schema',
          json_schema: RESPONSE_JSON_SCHEMA,
        },
        max_tokens: 2048,
        temperature: 0.1,
      })) as WorkersAiGenResponse
      try {
        return parseGeneration(out)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI binding generation returned unparseable output: ${String(lastErr)}`,
    )
  }
}

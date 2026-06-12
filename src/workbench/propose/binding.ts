// src/workbench/propose/binding.ts
// Type-only import: AiRunner is a structural seam, so this module stays free of
// #/retrieval runtime (the workbench barrel remains client-bundle-safe).
import type { AiRunner } from '#/retrieval'
import {
  buildProposeMessages,
  parseProposal,
  PROPOSE_JSON_SCHEMA,
  REPAIR_NOTE,
} from './prompt'
import type { WorkersAiProposeResponse } from './prompt'
import type { DiffProposer, ProposeContext, RawProposal } from './types'

/** env.AI-binding diff proposer (D11 co-located inference), the BindingGenerator
 *  pattern: one repair retry, then throw — an unparseable model is operational
 *  failure, never a silent non-proposal. */
export class BindingDiffProposer implements DiffProposer {
  readonly id: string
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/meta/llama-3.1-8b-instruct'
  }

  async propose(ctx: ProposeContext): Promise<RawProposal> {
    const base = buildProposeMessages(ctx)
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
          json_schema: PROPOSE_JSON_SCHEMA,
        },
        // A revised clause + short rationale is small; truncated JSON fails the
        // parse and lands in the repair retry rather than a corrupt proposal.
        max_tokens: 1024,
        temperature: 0.1,
      })) as WorkersAiProposeResponse
      try {
        return parseProposal(out)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI binding propose returned unparseable output: ${String(lastErr)}`,
    )
  }
}

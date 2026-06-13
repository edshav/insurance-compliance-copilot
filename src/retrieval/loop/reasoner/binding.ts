// src/retrieval/loop/reasoner/binding.ts
import type { AiRunner } from '../../ai-binding'
import type { CitedPassage } from '../../generate/types'
import type { LoopPlan, LoopReasoner, SufficiencyVerdict } from './types'
import {
  ASSESS_JSON_SCHEMA,
  buildAssessMessages,
  buildPlanMessages,
  parseAssess,
  parsePlan,
  PLAN_JSON_SCHEMA,
  REPAIR_NOTE,
} from './workers-ai'
import type { ReasonerMessage, WorkersAiReasonResponse } from './workers-ai'

/** env.AI-binding loop reasoner; prompts, schemas, and parsing single-sourced
 *  from the REST adapter so the two transports cannot drift. */
export class BindingLoopReasoner implements LoopReasoner {
  readonly id: string
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/meta/llama-3.1-8b-instruct-fast'
  }

  async plan(query: string): Promise<LoopPlan> {
    return this.runWithRepair(
      buildPlanMessages(query),
      PLAN_JSON_SCHEMA,
      parsePlan,
    )
  }

  async assess(
    query: string,
    passages: CitedPassage[],
  ): Promise<SufficiencyVerdict> {
    return this.runWithRepair(
      buildAssessMessages(query, passages),
      ASSESS_JSON_SCHEMA,
      parseAssess,
    )
  }

  private async runWithRepair<T>(
    base: ReasonerMessage[],
    jsonSchema: object,
    parse: (json: WorkersAiReasonResponse) => T,
  ): Promise<T> {
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const messages: ReasonerMessage[] =
        attempt === 0 ? base : [...base, { role: 'user', content: REPAIR_NOTE }]
      const out = (await this.ai.run(this.id, {
        messages,
        response_format: { type: 'json_schema', json_schema: jsonSchema },
        max_tokens: 512,
        temperature: 0.1,
      })) as WorkersAiReasonResponse
      try {
        return parse(out)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI binding reasoner returned unparseable output: ${String(lastErr)}`,
    )
  }
}

// src/retrieval/loop/reasoner/workers-ai.ts
import { z } from 'zod'
import type { CitedPassage } from '../../generate/types'
import type { LoopPlan, LoopReasoner, SufficiencyVerdict } from './types'

export type WorkersAiReasonResponse = {
  result?: { response?: unknown }
  response?: unknown
}

export type WorkersAiReasonerConfig = {
  accountId: string
  apiToken: string
  model?: string
}

const PlanSchema = z.object({
  queries: z.array(z.string().min(1)).default([]),
})
const AssessSchema = z.object({
  sufficient: z.boolean().default(false),
  followups: z.array(z.string().min(1)).default([]),
})

export const PLAN_JSON_SCHEMA = {
  type: 'object',
  properties: { queries: { type: 'array', items: { type: 'string' } } },
  required: ['queries'],
}
export const ASSESS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    sufficient: { type: 'boolean' },
    followups: { type: 'array', items: { type: 'string' } },
  },
  required: ['sufficient'],
}

const PLAN_SYSTEM = [
  'You plan retrieval over California insurance claims-handling law.',
  'Given a question, return a small set of focused search queries that together cover it.',
  'Decompose a multi-part question into one query per part; rewrite a vague question into a precise one.',
  'Prefer 1-3 queries. Use the exact statute/section tokens (e.g. 2695.7) when the question names them.',
  'Return ONLY a JSON object: {"queries": ["...", "..."]}. No prose outside the JSON.',
].join(' ')

const ASSESS_SYSTEM = [
  'You check whether retrieved passages are sufficient to answer a question about California insurance claims-handling law.',
  'If the passages fully support an answer, set sufficient=true and return no followups.',
  'If something needed is missing (e.g. a cross-referenced section the passages point to but do not include), set sufficient=false and list focused follow-up search queries to retrieve it.',
  'Return ONLY a JSON object: {"sufficient": true|false, "followups": ["..."]}. No prose outside the JSON.',
].join(' ')

export const REPAIR_NOTE =
  'Your previous response was not valid JSON matching the schema. Return ONLY a single valid JSON object now.'

/** Shared wrapped/bare/string-response handling (mirrors parseGeneration). */
function readResponse(json: WorkersAiReasonResponse): unknown {
  const raw = json.result?.response ?? json.response
  if (raw === undefined || raw === null) {
    throw new Error('Workers AI reasoner response had no content')
  }
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch (err) {
      throw new Error(
        `Workers AI reasoner response was not valid JSON: ${String(err)}`,
      )
    }
  }
  return raw
}

export function parsePlan(json: WorkersAiReasonResponse): LoopPlan {
  return { queries: PlanSchema.parse(readResponse(json)).queries }
}

export function parseAssess(json: WorkersAiReasonResponse): SufficiencyVerdict {
  const parsed = AssessSchema.parse(readResponse(json))
  return { sufficient: parsed.sufficient, followups: parsed.followups }
}

export type ReasonerMessage = { role: 'system' | 'user'; content: string }

export function buildPlanMessages(query: string): ReasonerMessage[] {
  return [
    { role: 'system', content: PLAN_SYSTEM },
    { role: 'user', content: `Question: ${query}` },
  ]
}

export function buildAssessMessages(
  query: string,
  passages: CitedPassage[],
): ReasonerMessage[] {
  const rendered =
    passages
      .map((p, i) => `[${i + 1}] ${p.citation}\n${p.text}`)
      .join('\n\n') || '(none)'
  return [
    { role: 'system', content: ASSESS_SYSTEM },
    {
      role: 'user',
      content: `Question: ${query}\n\nRetrieved passages:\n${rendered}`,
    },
  ]
}

export class WorkersAiLoopReasoner implements LoopReasoner {
  readonly id: string
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiReasonerConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/meta/llama-3.1-8b-instruct-fast'
    this.id = this.model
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
      const json = await this.call(messages, jsonSchema)
      try {
        return parse(json)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI reasoner returned unparseable output: ${String(lastErr)}`,
    )
  }

  private async call(
    messages: ReasonerMessage[],
    jsonSchema: object,
  ): Promise<WorkersAiReasonResponse> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages,
        response_format: { type: 'json_schema', json_schema: jsonSchema },
        max_tokens: 512,
        temperature: 0.1,
      }),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI reasoner failed: ${res.status} ${await res.text()}`,
      )
    }
    return (await res.json()) as WorkersAiReasonResponse
  }
}

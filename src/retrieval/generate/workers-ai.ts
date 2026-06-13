// src/retrieval/generate/workers-ai.ts
import { z } from 'zod'
import type { Generator, GenerationContext, RawGeneration } from './types'

export type WorkersAiGenResponse = {
  result?: { response?: unknown }
  response?: unknown
}

export type WorkersAiGenConfig = {
  accountId: string
  apiToken: string
  model?: string
}

const ClaimSchema = z.object({
  text: z.string().min(1),
  citation: z.string().min(1),
  quote: z.string().min(1),
})
const RawSchema = z.object({
  refused: z.boolean().default(false),
  reason: z.string().optional(),
  claims: z.array(ClaimSchema).default([]),
})

/** The claim's field list, single-sourced from ClaimSchema (the parse-side
 *  contract) so the response_format schema below cannot drift on which fields a
 *  claim has. All fields are strings, so the JSON-schema types are uniform. */
const CLAIM_FIELDS = Object.keys(ClaimSchema.shape)

/** Sent as response_format to constrain the model's output. The wrapper shape is
 *  pinned by hand to the known-good Workers AI json_schema wire format; only the
 *  per-claim field set is derived (see CLAIM_FIELDS) to keep it in lockstep with
 *  ClaimSchema. */
export const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    refused: { type: 'boolean' },
    reason: { type: 'string' },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: Object.fromEntries(
          CLAIM_FIELDS.map((f) => [f, { type: 'string' }]),
        ),
        required: CLAIM_FIELDS,
      },
    },
  },
  required: ['refused'],
}

const SYSTEM = [
  'You answer questions about California insurance claims-handling law using ONLY the numbered passages provided.',
  'For each assertion, emit a claim object: a standalone sentence (text), the exact citation string of the passage it comes from (citation), and a verbatim quote copied from that passage (quote).',
  'Quote text must be copied exactly from a passage — never paraphrase the quote.',
  'If the passages do not answer the question, set refused=true with a brief reason and return no claims.',
  'Return ONLY a JSON object matching the schema. No prose outside the JSON.',
].join(' ')

/** D5-tunable wording; kept deliberately strict for the cheap path. */
export function buildMessages(
  ctx: GenerationContext,
): { role: 'system' | 'user'; content: string }[] {
  const passages = ctx.passages
    .map(
      (p, i) =>
        `[${i + 1}] citation: ${p.citation}\n${p.heading ? `heading: ${p.heading}\n` : ''}text: ${p.text}`,
    )
    .join('\n\n')
  return [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: `Question: ${ctx.query}\n\nPassages:\n${passages}`,
    },
  ]
}

/** Tolerates wrapped (result.response) and bare (response) shapes, and a response
 *  that is either a structured object or a JSON string. Throws on missing/invalid. */
export function parseGeneration(json: WorkersAiGenResponse): RawGeneration {
  const raw = json.result?.response ?? json.response
  if (raw === undefined || raw === null) {
    throw new Error('Workers AI generation response had no content')
  }
  let obj: unknown = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch (err) {
      throw new Error(
        `Workers AI generation response was not valid JSON: ${String(err)}`,
      )
    }
  }
  const parsed = RawSchema.parse(obj)
  // `||` not `??`: an empty-string reason is as useless as a missing one, so
  // fall back to a placeholder rather than surfacing a reasonless refusal.
  if (parsed.refused)
    return { refused: true, reason: parsed.reason || 'unspecified' }
  return { refused: false, claims: parsed.claims }
}

export const REPAIR_NOTE =
  'Your previous response was not valid JSON matching the schema. Return ONLY a single valid JSON object now.'

export class WorkersAiGenerator implements Generator {
  readonly id: string
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiGenConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/meta/llama-3.1-8b-instruct-fast'
    this.id = this.model
  }

  async generate(ctx: GenerationContext): Promise<RawGeneration> {
    const base = buildMessages(ctx)
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const messages =
        attempt === 0
          ? base
          : [...base, { role: 'user' as const, content: REPAIR_NOTE }]
      const json = await this.call(messages)
      try {
        return parseGeneration(json)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI generation returned unparseable output: ${String(lastErr)}`,
    )
  }

  private async call(
    messages: { role: string; content: string }[],
  ): Promise<WorkersAiGenResponse> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages,
        response_format: {
          type: 'json_schema',
          json_schema: RESPONSE_JSON_SCHEMA,
        },
        // Headroom for multi-claim answers that quote long passages: if the
        // JSON is truncated mid-object the parse fails, the single repair retry
        // truncates again, and generateAnswer throws instead of answering. D5
        // can tune this against measured answer lengths.
        max_tokens: 2048,
        temperature: 0.1,
      }),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI generation failed: ${res.status} ${await res.text()}`,
      )
    }
    return (await res.json()) as WorkersAiGenResponse
  }
}

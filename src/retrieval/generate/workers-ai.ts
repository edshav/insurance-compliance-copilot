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

// Content- and shape-permissive on purpose. json_object output is free-form, so
// a claim field may come back empty, null, missing, or wrong-typed. Coerce every
// field to a string ('' on anything else) and tolerate a malformed claim/array;
// the deterministic verifyClaims guard is the single content arbiter — it drops
// empty/short/unlocatable quotes. The parser must NOT crash on model sloppiness:
// a thrown parse aborts the whole generation instead of degrading to a refusal.
// Genuinely broken output still throws — non-JSON fails JSON.parse, and a
// non-object response fails RawSchema below — both stay operational errors, not
// refusals (keeping the refusal eval set uncontaminated).
const flexStr = z.string().catch('')
const ClaimSchema = z
  .object({ text: flexStr, citation: flexStr, quote: flexStr })
  .catch({ text: '', citation: '', quote: '' })
const RawSchema = z.object({
  refused: z.boolean().catch(false),
  reason: z.string().nullish().catch(undefined),
  claims: z.array(ClaimSchema).catch([]),
})

/** The non-message request fields, single-sourced so the REST adapter and the
 *  env.AI binding adapter cannot drift. `json_object` mode (NOT `json_schema`):
 *  the rigid grammar constraint collapsed @cf/meta/llama-3.1-8b-instruct-fast
 *  onto an empty claims array for answerable questions — a D5 A/B spike measured
 *  24/32 → 0/32 empty when switched, prompt/retrieval/verify held constant.
 *  json_object keeps a valid-JSON guarantee without the grammar.
 *
 *  max_tokens headroom: a truncated JSON object fails the parse, the single
 *  repair retry truncates again, and generateAnswer throws instead of answering.
 *  D5 can tune this against measured answer lengths. */
export const GENERATION_REQUEST_OPTS = {
  response_format: { type: 'json_object' as const },
  max_tokens: 2048,
  temperature: 0.1,
} as const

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
      body: JSON.stringify({ messages, ...GENERATION_REQUEST_OPTS }),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI generation failed: ${res.status} ${await res.text()}`,
      )
    }
    return (await res.json()) as WorkersAiGenResponse
  }
}

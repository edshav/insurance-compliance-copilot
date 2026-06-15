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
 *  D5 can tune this against measured answer lengths.
 *
 *  No repetition_penalty: a 1.1 trial to curb the model's occasional repetitive/
 *  garbled output (Cluster C) measurably DROPPED citation-span validity — a
 *  repetition penalty pushes the model off the verbatim quotes the verify guard
 *  requires. Quote fidelity wins; repetition stays a tracked Cluster-C residual. */
export const GENERATION_REQUEST_OPTS = {
  response_format: { type: 'json_object' as const },
  max_tokens: 2048,
  temperature: 0.1,
} as const

const SYSTEM = [
  'You answer questions about California insurance claims-handling law using ONLY the numbered passages provided.',
  'For each assertion, emit a claim object: a standalone sentence (text), the exact citation string of the passage it comes from (citation), and a verbatim quote copied from that passage (quote).',
  'Quote text must be copied exactly from a passage — never paraphrase the quote.',
  'Only answer if a passage DIRECTLY addresses the specific question asked. If the passages cover related but different topics, or do not directly answer the question, set refused=true with a brief reason and return no claims — do not stretch a tangential passage into an answer.',
  'Return ONLY a JSON object matching the schema. No prose outside the JSON.',
].join(' ')

/** One passage block, formatted identically for the real turn and the exemplars. */
function formatPassages(passages: GenerationContext['passages']): string {
  return passages
    .map(
      (p, i) =>
        `[${i + 1}] citation: ${p.citation}\n${p.heading ? `heading: ${p.heading}\n` : ''}text: ${p.text}`,
    )
    .join('\n\n')
}

function userTurn(query: string, passagesBlock: string): string {
  return `Question: ${query}\n\nPassages:\n${passagesBlock}`
}

// Two-shot exemplars (D5 Phase 2): a positive answer + a refusal, so the "emit a
// grounded claim" signal is balanced by a "refuse when the passages are only
// tangential" signal — the failure mode the json_object switch surfaced on the
// no-answer set (verbatim-quotable but off-topic passages were stretched into
// answers). Both use a non-numeric, non-golden provision (10 CCR § 2695.10(a))
// so the exemplar can never leak a scored fact into a real answer (and the verify
// guard drops any parroted quote that isn't in the caller's real passages).
const ANTI_DISCRIMINATION =
  "No insurer shall base or vary its claims settlement practices, or its standard of scrutiny and review, upon the claimant's age, gender, income, religion, language, sexual orientation, ancestry, national origin, or physical disability, or upon the territory of the property or person insured."

const EXEMPLAR_TURNS: { role: 'user' | 'assistant'; content: string }[] = [
  {
    role: 'user',
    content: userTurn(
      "May an insurer vary its claims settlement practices based on the claimant's age?",
      `[1] citation: 10 CCR § 2695.10(a)\ntext: ${ANTI_DISCRIMINATION}`,
    ),
  },
  {
    role: 'assistant',
    content: JSON.stringify({
      refused: false,
      claims: [
        {
          text: "An insurer may not base or vary its claims settlement practices on the claimant's age.",
          citation: '10 CCR § 2695.10(a)',
          quote:
            "No insurer shall base or vary its claims settlement practices, or its standard of scrutiny and review, upon the claimant's age",
        },
      ],
    }),
  },
  {
    role: 'user',
    content: userTurn(
      'What are the federal Medicare appeal deadlines for a denied health claim?',
      `[1] citation: 10 CCR § 2695.10(a)\ntext: ${ANTI_DISCRIMINATION}`,
    ),
  },
  {
    role: 'assistant',
    content: JSON.stringify({
      refused: true,
      reason:
        'The passages cover California claims-handling practices but do not address federal Medicare appeal deadlines.',
    }),
  },
]

/** D5-tunable wording; kept deliberately strict for the cheap path. */
export function buildMessages(
  ctx: GenerationContext,
): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  return [
    { role: 'system', content: SYSTEM },
    ...EXEMPLAR_TURNS,
    {
      role: 'user',
      content: userTurn(ctx.query, formatPassages(ctx.passages)),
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

// src/workbench/propose/prompt.ts
import { z } from 'zod'
import type { ProposeContext, RawProposal } from './types'

/** Workers AI chat output, wrapped (REST `result.response`) or bare (binding
 *  `response`) — same tolerance as the generator's parse. */
export type WorkersAiProposeResponse = {
  result?: { response?: unknown }
  response?: unknown
}

/** Shape-only: content checks (unchanged / empty / overlong) are the
 *  assemble-diff guards' job, and guard failures are first-class
 *  `no_proposal` outcomes rather than parse throws. */
const RawProposalSchema = z.object({
  revisedClauseText: z.string(),
  rationale: z.string(),
})

const PROPOSAL_FIELDS = Object.keys(RawProposalSchema.shape)

/** response_format schema; field set derived from RawProposalSchema so the
 *  wire format cannot drift from the parse-side contract. */
export const PROPOSE_JSON_SCHEMA = {
  type: 'object',
  properties: Object.fromEntries(
    PROPOSAL_FIELDS.map((f) => [f, { type: 'string' }]),
  ),
  required: PROPOSAL_FIELDS,
}

const SYSTEM = [
  'You revise one clause of an insurer claims-handling SOP so it conforms to the California regulation passages provided.',
  'Propose the MINIMAL revision: keep the clause wording, voice, and structure; change only what the cited law requires.',
  'Return revisedClauseText (the full revised clause) and rationale (one or two sentences explaining the change, naming the citation that requires it).',
  'Do not invent requirements that are not in the passages.',
  'Return ONLY a JSON object matching the schema. No prose outside the JSON.',
].join(' ')

export function buildProposeMessages(
  ctx: ProposeContext,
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
      content: `SOP clause ${ctx.clauseRef}:\n${ctx.clauseText}\n\nControlling regulation passages:\n${passages}`,
    },
  ]
}

/** Tolerates wrapped/bare shapes and object/JSON-string responses. Throws on
 *  missing or malformed content (operational — the caller's retry handles it). */
export function parseProposal(json: WorkersAiProposeResponse): RawProposal {
  const raw = json.result?.response ?? json.response
  if (raw === undefined || raw === null) {
    throw new Error('Workers AI propose response had no content')
  }
  let obj: unknown = raw
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw)
    } catch (err) {
      throw new Error(
        `Workers AI propose response was not valid JSON: ${String(err)}`,
      )
    }
  }
  return RawProposalSchema.parse(obj)
}

export const REPAIR_NOTE =
  'Your previous response was not valid JSON matching the schema. Return ONLY a single valid JSON object now.'

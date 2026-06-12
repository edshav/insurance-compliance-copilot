// src/workbench/assemble-diff.ts
import { wordDiff } from './text-diff'
import type { RawProposal } from './propose/types'
import type { CardPassage, LawCitation, ProposeResponse } from './types'
import type { RegisterRow } from '#/artifact'

/** Longest clause the guards accept. Generous vs. the seeded clauses (~100
 *  chars); a model that balloons a "minimal revision" past this is not
 *  minimal. PLACEHOLDER — D5-tunable. */
const MAX_CLAUSE_CHARS = 800

const normalize = (s: string): string => s.trim().replace(/\s+/g, ' ')

function dedupeCitations(passages: CardPassage[]): LawCitation[] {
  const seen = new Set<string>()
  const out: LawCitation[] = []
  for (const p of passages) {
    if (seen.has(p.citation)) continue
    seen.add(p.citation)
    out.push({ citation: p.citation, sourceUrl: p.sourceUrl })
  }
  return out
}

/**
 * Deterministic guards + view-model assembly for the propose step. The model
 * authors only the revised text and rationale; the structured diff — the
 * before-state (the decide round's concurrency token), the human-approved
 * `conforms` after-status (slice-1 invalidation rule, second arm), and the
 * grounding citations (the row's own controllingCitations) — is built here.
 * Guard failures are first-class `no_proposal` outcomes, never throws.
 */
export function assembleDiffPayload(
  artifactId: string,
  row: RegisterRow,
  raw: RawProposal,
  lawPassages: CardPassage[],
): ProposeResponse {
  // normalize() trims and collapses internal whitespace so the text the human
  // reviews in the DiffCard is byte-identical to what is written on accept.
  const revised = normalize(raw.revisedClauseText)
  const rationale = raw.rationale.trim()
  if (
    revised.length === 0 ||
    revised.length > MAX_CLAUSE_CHARS ||
    rationale.length === 0
  ) {
    return { kind: 'no_proposal', reason: 'invalid' }
  }
  if (normalize(revised) === normalize(row.clauseText)) {
    return { kind: 'no_proposal', reason: 'unchanged' }
  }
  return {
    kind: 'proposed',
    clauseRef: row.clauseRef,
    diff: {
      artifactId,
      rowId: row.id,
      before: { clauseText: row.clauseText, status: row.status },
      after: { clauseText: revised, status: 'conforms' },
      citations: row.controllingCitations,
      rationale,
    },
    textDiff: wordDiff(row.clauseText, revised),
    citations: dedupeCitations(lawPassages),
    lawPassages,
  }
}

// src/workbench/assemble-diff.ts
import { wordDiff } from './text-diff'
import type { RawProposal } from './propose/types'
import type {
  CardPassage,
  LawCitation,
  ProposalResult,
  ProposeResponse,
} from './types'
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

/** Deterministic guards + DOMAIN proposal assembly. The model authors only the
 *  revised text + rationale; the structured diff (before-state, the human-approved
 *  `conforms` after-status, the row's own citations) is built here. Guard failures
 *  are first-class no_proposal outcomes, never throws. No textDiff here — that is
 *  the card's concern (toDiffCard). */
export function buildProposalResult(
  artifactId: string,
  row: RegisterRow,
  raw: RawProposal,
  lawPassages: CardPassage[],
): ProposalResult {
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
    citations: dedupeCitations(lawPassages),
    lawPassages,
  }
}

/** Project a domain ProposalResult to the diff card: add the word-level diff the
 *  card renders. Derivable from the diff (before.clauseText → after.clauseText). */
export function toDiffCard(result: ProposalResult): ProposeResponse {
  if (result.kind === 'no_proposal') return result
  return {
    ...result,
    textDiff: wordDiff(
      result.diff.before.clauseText,
      result.diff.after.clauseText,
    ),
  }
}

/** Transitional alias — removed when /api/propose moves to #/server (Task 6). */
export function assembleDiffPayload(
  artifactId: string,
  row: RegisterRow,
  raw: RawProposal,
  lawPassages: CardPassage[],
): ProposeResponse {
  return toDiffCard(buildProposalResult(artifactId, row, raw, lawPassages))
}

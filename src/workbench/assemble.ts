// src/workbench/assemble.ts
import { parseCitation } from '#/shared'
import type { CitationPath } from '#/shared'
import type { ComplianceRegister } from '#/artifact'
import type { AgenticResult } from '#/retrieval'
import { matchImpact } from './impact'
import type { AnswerResult, CardPassage } from './types'

/** Claim citations, deduped and structurally parsed. An unparseable citation is
 *  skipped (defensive — verified citations round-trip formatCitation by
 *  construction): it costs only its impact rows, never the card. */
function claimCitationPaths(claims: { citation: string }[]): CitationPath[] {
  const seen = new Set<string>()
  const paths: CitationPath[] = []
  for (const c of claims) {
    if (seen.has(c.citation)) continue
    seen.add(c.citation)
    try {
      paths.push(parseCitation(c.citation))
    } catch {
      // skip — see doc comment
    }
  }
  return paths
}

/** AgenticResult → the card view-model (the generative-UI contract, D23).
 *  Claims and passages stay as parallel lists joined by chunkId at render time;
 *  the join is total by construction (verified claims derive chunkId from the
 *  passage set), and the UI degrades per-claim if it ever isn't. */
export function buildAnswerResult(
  question: string,
  result: AgenticResult,
  register: ComplianceRegister,
): AnswerResult {
  const route = {
    complexity: result.route.complexity,
    signals: result.route.signals,
    iterations: result.iterations,
  }
  if (result.answer.kind === 'refused') {
    const { reason, detail } = result.answer
    return { kind: 'refused', question, reason, detail, route }
  }
  const passages: CardPassage[] = result.passages.map((p) => ({
    chunkId: p.chunkId,
    citation: p.citation,
    heading: p.heading,
    text: p.text,
    sourceUrl: p.sourceUrl,
  }))
  return {
    kind: 'answered',
    question,
    answer: result.answer.answer,
    claims: result.answer.claims.map(({ text, citation, quote, chunkId }) => ({
      text,
      citation,
      quote,
      chunkId,
    })),
    passages,
    impact: matchImpact(claimCitationPaths(result.answer.claims), register),
    artifactId: register.artifactId,
    route,
  }
}

/** Transitional alias — removed when /api/answer moves to #/server (Task 6). */
export const assemblePayload = buildAnswerResult

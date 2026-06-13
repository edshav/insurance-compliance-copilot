// src/retrieval/generate/verify.ts
import { locateSpan, normalize, normalizeWithMap } from '#/shared'
import type { CitedPassage, GroundedClaim, RawClaim } from './types'

/**
 * The deterministic guard's teeth. For each raw claim, locate its quote inside
 * the passages (whitespace/case/punct-tolerant, via the shared fold), snap it to
 * the exact source substring, and derive the authoritative citation/chunkId from
 * the passage where it was found. Drop-and-keep: too-short or unlocatable quotes
 * are dropped.
 */
export function verifyClaims(
  claims: RawClaim[],
  passages: CitedPassage[],
  minQuoteChars: number,
): GroundedClaim[] {
  const indexed = passages.map((p) => ({ p, hay: normalizeWithMap(p.text) }))
  const kept: GroundedClaim[] = []

  for (const claim of claims) {
    const nq = normalize(claim.quote)
    if (nq.length === 0 || nq.length < minQuoteChars) continue

    const matches: { p: CitedPassage; span: { start: number; end: number } }[] =
      []
    for (const cand of indexed) {
      const span = locateSpan(cand.hay, nq)
      if (span) matches.push({ p: cand.p, span })
    }
    if (matches.length === 0) continue

    // Resolve provenance without fabricating it. Prefer passages whose citation
    // the model actually asserted; if none corroborate it AND the quote spans
    // passages with DIFFERENT citations, the source is ambiguous — drop the
    // claim. When every match shares one citation, the highest-reranked wins.
    const corroborated = matches.filter((m) => m.p.citation === claim.citation)
    let pool = corroborated
    if (pool.length === 0) {
      const distinct = new Set(matches.map((m) => m.p.citation))
      if (distinct.size > 1) continue
      pool = matches
    }
    pool.sort((a, b) => b.p.rerankScore - a.p.rerankScore)

    const best = pool[0]
    kept.push({
      text: claim.text,
      citation: best.p.citation,
      quote: best.p.text.slice(best.span.start, best.span.end),
      chunkId: best.p.chunkId,
    })
  }
  return kept
}

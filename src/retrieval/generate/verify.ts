// src/retrieval/generate/verify.ts
import type { CitedPassage, GroundedClaim, RawClaim } from './types'

/** Normalize `s` while recording, for each normalized char, its index in the
 *  source. Lower-cases; folds every straight/curly quote (single AND double) to
 *  one ASCII apostrophe and the en/em dashes to a hyphen; collapses each
 *  whitespace run to a single space (mapped to the run's first char). Only
 *  whitespace-collapse changes length — every kept char maps 1:1, so a
 *  normalized-string offset can be snapped back to a source offset.
 *
 *  Each curly glyph carries an inline label: the literal characters are visually
 *  indistinguishable from ASCII quotes, which once let the needle and haystack
 *  fold disjoint sets and silently drop valid quotes (the bug this fold closes). */
function normalizeWithMap(s: string): { norm: string; map: number[] } {
  let norm = ''
  const map: number[] = []
  let prevSpace = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (/\s/.test(ch)) {
      if (!prevSpace) {
        norm += ' '
        map.push(i)
        prevSpace = true
      }
      continue
    }
    let c = ch.toLowerCase()
    if (
      c === '"' ||
      c === "'" ||
      c === '‘' || // ‘ left single quote
      c === '’' || // ’ right single quote
      c === '“' || // “ left double quote
      c === '”' //    ” right double quote
    ) {
      c = "'"
    } else if (c === '–' || c === '—') {
      // – en dash, — em dash
      c = '-'
    }
    norm += c
    map.push(i)
    prevSpace = false
  }
  return { norm, map }
}

/** Lower-case, fold quotes/dashes, collapse whitespace, trim. Derived from
 *  normalizeWithMap so the needle (model quote) and the haystack (passage) can
 *  never disagree on the fold rules — they are the SAME rules. */
function normalize(s: string): string {
  return normalizeWithMap(s).norm.trim()
}

/**
 * The deterministic guard's teeth. For each raw claim, locate its quote inside
 * the passages (whitespace/case/punct-tolerant), snap it to the exact
 * source substring, and derive the authoritative citation/chunkId from the
 * passage where it was found. Drop-and-keep: too-short or unlocatable quotes
 * are dropped.
 */
export function verifyClaims(
  claims: RawClaim[],
  passages: CitedPassage[],
  minQuoteChars: number,
): GroundedClaim[] {
  const indexed = passages.map((p) => ({ p, ...normalizeWithMap(p.text) }))
  const kept: GroundedClaim[] = []

  for (const claim of claims) {
    const nq = normalize(claim.quote)
    if (nq.length === 0 || nq.length < minQuoteChars) continue

    const matches: { p: CitedPassage; map: number[]; idx: number }[] = []
    for (const cand of indexed) {
      const idx = cand.norm.indexOf(nq)
      if (idx >= 0) matches.push({ p: cand.p, map: cand.map, idx })
    }
    if (matches.length === 0) continue

    // Resolve provenance without fabricating it. Prefer passages whose citation
    // the model actually asserted; if none corroborate it AND the quote spans
    // passages with DIFFERENT citations, the source is ambiguous — drop the
    // claim rather than attribute it to a section by rerank order alone (the
    // refuse-if-unsupported discipline applied to citations). When every match
    // shares one citation, provenance is unambiguous and the highest-reranked
    // chunk wins.
    const corroborated = matches.filter((m) => m.p.citation === claim.citation)
    let pool = corroborated
    if (pool.length === 0) {
      const distinct = new Set(matches.map((m) => m.p.citation))
      if (distinct.size > 1) continue
      pool = matches
    }
    pool.sort((a, b) => b.p.rerankScore - a.p.rerankScore)

    const best = pool[0]
    const start = best.map[best.idx]
    const end = best.map[best.idx + nq.length - 1] + 1
    kept.push({
      text: claim.text,
      citation: best.p.citation,
      quote: best.p.text.slice(start, end),
      chunkId: best.p.chunkId,
    })
  }
  return kept
}

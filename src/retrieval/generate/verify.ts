// src/retrieval/generate/verify.ts
import type { CitedPassage, GroundedClaim, RawClaim } from './types'

/** Lower-case, fold smart quotes/dashes, collapse whitespace, trim. */
function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[''""]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Normalize while recording, for each normalized char, its index in the source.
 *  Only whitespace-collapse changes length; every kept char maps 1:1. */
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
    if (c === '‘' || c === '’' || c === '“' || c === '”') c = "'"
    else if (c === '–' || c === '—') c = '-'
    norm += c
    map.push(i)
    prevSpace = false
  }
  return { norm, map }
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
    if (nq.length < minQuoteChars) continue

    const matches: { p: CitedPassage; map: number[]; idx: number }[] = []
    for (const cand of indexed) {
      const idx = cand.norm.indexOf(nq)
      if (idx >= 0) matches.push({ p: cand.p, map: cand.map, idx })
    }
    if (matches.length === 0) continue

    matches.sort((a, b) => {
      const aPref = a.p.citation === claim.citation ? 0 : 1
      const bPref = b.p.citation === claim.citation ? 0 : 1
      return aPref - bPref || b.p.rerankScore - a.p.rerankScore
    })

    const best = matches[0]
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

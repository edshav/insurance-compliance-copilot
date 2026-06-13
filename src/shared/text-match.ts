// src/shared/text-match.ts
// The single normalization + span-location fold shared by the generation refuse
// guard (verifyClaims) and the M3 citation-span scorer, so the two can never
// disagree on what "this quote exists in this text" means.

/** Normalize `s` while recording, for each normalized char, its index in the
 *  source. Lower-cases; folds every straight/curly quote (single AND double) to
 *  one ASCII apostrophe and the en/em dashes to a hyphen; collapses each
 *  whitespace run to a single space (mapped to the run's first char). Only
 *  whitespace-collapse changes length — every kept char maps 1:1, so a
 *  normalized-string offset can be snapped back to a source offset. */
export function normalizeWithMap(s: string): { norm: string; map: number[] } {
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
      c === '‘' || // left single quote
      c === '’' || // right single quote
      c === '“' || // left double quote
      c === '”' //    right double quote
    ) {
      c = "'"
    } else if (c === '–' || c === '—') {
      // en dash, em dash
      c = '-'
    }
    norm += c
    map.push(i)
    prevSpace = false
  }
  return { norm, map }
}

/** Lower-case, fold quotes/dashes, collapse whitespace, trim. Derived from
 *  normalizeWithMap so a needle and a haystack can never disagree on the fold. */
export function normalize(s: string): string {
  return normalizeWithMap(s).norm.trim()
}

/** Locate `needleNorm` (already normalized) inside a normalized haystack, and
 *  return the span as SOURCE offsets (sliceable from the original string), or
 *  null if absent / empty. */
export function locateSpan(
  haystack: { norm: string; map: number[] },
  needleNorm: string,
): { start: number; end: number } | null {
  if (needleNorm.length === 0) return null
  const idx = haystack.norm.indexOf(needleNorm)
  if (idx < 0) return null
  const start = haystack.map[idx]
  const end = haystack.map[idx + needleNorm.length - 1] + 1
  return { start, end }
}

export type MarkerKind = 'alpha-lower' | 'numeric' | 'alpha-upper'

export interface Marker {
  token: string
  label: string
  kind: MarkerKind
  rank: number
  rest: string
}

const RANK: Record<MarkerKind, number> = {
  'alpha-lower': 1,
  numeric: 2,
  'alpha-upper': 3,
}

const MARKER_RE = /^\((\d+|[A-Za-z])\)(?: (.*))?$/

/**
 * Classify a line's leading subsection marker.
 * Returns null for plain body text. Throws on a marker-like token we don't
 * support (e.g. a roman-numeral clause) so corpus drift fails loudly rather
 * than silently dropping text.
 */
export function classifyMarker(line: string): Marker | null {
  const m = line.match(MARKER_RE)
  if (!m) {
    if (/^\([^)]*\)/.test(line)) {
      throw new Error(`Unrecognized subsection marker: ${JSON.stringify(line)}`)
    }
    return null
  }
  const token = m[1]
  const rest = m[2] || ''
  const kind: MarkerKind = /^\d+$/.test(token)
    ? 'numeric'
    : /^[a-z]$/.test(token)
      ? 'alpha-lower'
      : 'alpha-upper'
  return { token, label: `(${token})`, kind, rank: RANK[kind], rest }
}

// src/evals/score.ts
// Pure, deterministic scorers (+ one Judge-seam metric) over captured pipeline
// outputs vs. the golden ground truth, aggregated into a layer-grouped
// Scorecard. node:fs-free + barrel-exported — the unit Promptfoo wraps as custom
// JS assertions next slice. See the spec for the metric set (A–F).
import {
  formatCitation,
  locateSpan,
  normalize,
  normalizeWithMap,
  parseCitation,
} from '#/shared'

/** The Promptfoo-shaped per-metric result. `score` is the continuous source of
 *  truth; `pass` is `score >= threshold` (threshold centralized + overridable). */
export type MetricScore = { pass: boolean; score: number; reason: string }

/** Default pass cutoffs — Promptfoo/D5 OVERRIDE these next slice (the CI
 *  threshold is deferred tuning per D5; scorers must not hardcode it inline).
 *  Span/fact/semantic default to 1.0 because an unlocatable quote, a missing
 *  required fact, or an unentailed claim is a genuine invariant breach;
 *  citationAccuracy is a graded F1, so its default is the only soft one. */
export const DEFAULT_THRESHOLDS = {
  citationSpan: 1.0,
  citationAccuracy: 0.5,
  factFaithfulness: 1.0,
  semanticFaithfulness: 1.0,
  retrievalRecall: 1.0,
} as const

/** One claim of an answered output (the shape `answerSchema` validates). */
export type EvalClaim = {
  text: string
  citation: string
  quote: string
  chunkId: string
}

/** Canonical spelling of a citation (folds spacing/format differences). */
export function canonicalCitation(citation: string): string {
  return formatCitation(parseCitation(citation))
}

/** True when `a` is the same citation as `r` or a subsection-DESCENDANT of `r`
 *  (as-specific-or-more). Citing a broader/parent section does NOT cover a more
 *  specific required citation. */
export function isCitationWithin(a: string, r: string): boolean {
  const pa = parseCitation(a)
  const pr = parseCitation(r)
  if (pa.instrument !== pr.instrument || pa.section !== pr.section) return false
  if (pa.subsectionPath.length < pr.subsectionPath.length) return false
  return pr.subsectionPath.every((seg, i) => pa.subsectionPath[i] === seg)
}

/**
 * Metric A — each claim's quote must be verbatim-present in the ENACTED TEXT of
 * the section it cites (the source of truth, not retrieved passages). Uses the
 * shared fold, so it agrees exactly with the pipeline guard.
 */
export function scoreCitationSpan(
  claims: EvalClaim[],
  corpusText: Map<string, string>,
  threshold: number = DEFAULT_THRESHOLDS.citationSpan,
): MetricScore & { detail: { citation: string; located: boolean }[] } {
  const detail = claims.map((c) => {
    const src = corpusText.get(canonicalCitation(c.citation))
    const located =
      src !== undefined &&
      locateSpan(normalizeWithMap(src), normalize(c.quote)) !== null
    return { citation: c.citation, located }
  })
  const located = detail.filter((d) => d.located).length
  const score = detail.length === 0 ? 1 : located / detail.length
  return {
    pass: score >= threshold,
    score,
    reason: `${located}/${detail.length} claim quotes present in cited enacted text`,
    detail,
  }
}

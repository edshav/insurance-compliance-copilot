// src/evals/score.ts
// Pure, deterministic scorers (+ one Judge-seam metric) over captured pipeline
// outputs vs. the golden ground truth, aggregated into a layer-grouped
// Scorecard. node:fs-free + barrel-exported — the unit Promptfoo wraps as custom
// JS assertions next slice. See the spec for the metric set (A–F).
import { formatCitation, parseCitation } from '#/shared'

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

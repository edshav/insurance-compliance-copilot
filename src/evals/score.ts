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
import type { Judge } from './judge'
import type {
  ExpectedFact,
  GoldenItem,
  GoldenOutput,
  NoAnswerItem,
} from './schema'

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

/**
 * Metric B — do the answer's citations COVER the required controlling sections?
 * Coverage is directional (spec): a required R is covered by an answer citation
 * A only when A === R or A is a subsection-DESCENDANT of R (as-specific-or-more).
 * Surfaces precision AND recall — over-citing (recall 1, precision <1) and
 * under-citing (recall <1) are different failures. score = F1.
 */
export function scoreCitationAccuracy(
  claims: EvalClaim[],
  requiredCitations: string[],
  threshold: number = DEFAULT_THRESHOLDS.citationAccuracy,
): MetricScore & {
  detail: {
    precision: number
    recall: number
    missing: string[]
    extra: string[]
  }
} {
  const required = [...new Set(requiredCitations.map(canonicalCitation))]
  const answer = [...new Set(claims.map((c) => canonicalCitation(c.citation)))]
  const covers = (a: string, r: string) => a === r || isCitationWithin(a, r)

  const missing = required.filter((r) => !answer.some((a) => covers(a, r)))
  const extra = answer.filter((a) => !required.some((r) => covers(a, r)))

  const recall =
    required.length === 0
      ? 1
      : (required.length - missing.length) / required.length
  // precision is mathematically undefined for an empty answer set; 0 (not 1) is
  // the right sentinel — an answered item that cites nothing relevant must NOT
  // score as perfectly precise. Yields F1 0 in every reachable case.
  const precision =
    answer.length === 0 ? 0 : (answer.length - extra.length) / answer.length
  const score =
    precision + recall === 0
      ? 0
      : (2 * precision * recall) / (precision + recall)

  return {
    pass: score >= threshold,
    score,
    reason: `citation precision ${precision.toFixed(2)} / recall ${recall.toFixed(2)} (F1 ${score.toFixed(2)})`,
    detail: { precision, recall, missing, extra },
  }
}

/** Numbers stated with a "days" unit in the answer (the corpus's only fact
 *  unit). Matches "15 calendar days", "40 days", and the statute's parenthetical
 *  form "fifteen (15) calendar days" (the digits inside the parens are read). */
function statedDayValues(answer: string): Set<number> {
  const out = new Set<number>()
  const re = /(\d+)\)?\s*(?:calendar|business|working)?\s*days?\b/gi
  for (const m of answer.matchAll(re)) out.add(Number(m[1]))
  return out
}

function factPresent(answer: string, fact: ExpectedFact): boolean {
  if (typeof fact.value === 'number') {
    return statedDayValues(answer).has(fact.value)
  }
  return answer.toLowerCase().includes(String(fact.value).toLowerCase())
}

/**
 * Metric C (centerpiece) — a HIGH-PRECISION contradiction detector, NOT a
 * complete factuality evaluator. For each expectedFact: `present` when its
 * value+unit appears; `contradicted` (bounded heuristic) when the value is
 * ABSENT and a different same-unit value appears that is NOT another fact's
 * value (so a legit multi-fact answer never false-positives). Graded:
 * contradiction → 0; else present/total.
 */
export function scoreFactFaithfulness(
  answer: string,
  facts: ExpectedFact[],
  threshold: number = DEFAULT_THRESHOLDS.factFaithfulness,
): MetricScore & {
  detail: { present: string[]; missing: string[]; contradicted: string[] }
} {
  const numericFacts = facts.filter((f) => typeof f.value === 'number')
  const otherValues = (self: ExpectedFact) =>
    new Set(
      numericFacts.filter((f) => f !== self).map((f) => f.value as number),
    )
  const stated = statedDayValues(answer)

  const present: string[] = []
  const missing: string[] = []
  const contradicted: string[] = []

  for (const f of facts) {
    if (factPresent(answer, f)) {
      present.push(f.key)
      continue
    }
    const others = otherValues(f)
    const conflicting =
      typeof f.value === 'number' &&
      [...stated].some((n) => n !== f.value && !others.has(n))
    if (conflicting) contradicted.push(f.key)
    else missing.push(f.key)
  }

  const score =
    facts.length === 0
      ? 1
      : contradicted.length > 0
        ? 0
        : present.length / facts.length
  return {
    pass: score >= threshold,
    score,
    reason:
      contradicted.length > 0
        ? `contradicted facts: ${contradicted.join(', ')}`
        : `${present.length}/${facts.length} expected facts stated`,
    detail: { present, missing, contradicted },
  }
}

/** A captured passage (the shape `passageSchema` validates). */
export type EvalPassage = {
  chunkId: string
  citation: string
  heading: string | null
  text: string
  rerankScore: number
  sourceUrl: string
}

export type RefusalOutcome =
  | 'true-answer'
  | 'over-refused'
  | 'true-refusal'
  | 'should-have-refused'

/** Metric E (per item) — expected behavior vs. actual, refuse as the positive
 *  class (so over-refusal — the dominant cluster — surfaces as low precision). */
export function classifyRefusal(
  expected: 'answer' | 'refuse',
  answer: GoldenOutput['answer'],
): RefusalOutcome {
  const refused = answer.kind === 'refused'
  if (expected === 'refuse')
    return refused ? 'true-refusal' : 'should-have-refused'
  return refused ? 'over-refused' : 'true-answer'
}

/**
 * Metric F (diagnostic; separable retrieval signal) — were the required
 * citations retrieved, and at what rank? A passage covers R when its citation is
 * R or a subsection-descendant of R. Likely to graduate to a headline metric.
 */
export function scoreRetrieval(
  passages: EvalPassage[],
  requiredCitations: string[],
): {
  citationRecall: number
  citationMrr: number
  ranks: Record<string, number | null>
} {
  const required = [...new Set(requiredCitations.map(canonicalCitation))]
  const cites = passages.map((p) => canonicalCitation(p.citation))
  const ranks: Record<string, number | null> = {}
  for (const r of required) {
    const idx = cites.findIndex((a) => a === r || isCitationWithin(a, r))
    ranks[r] = idx < 0 ? null : idx + 1
  }
  const found = required.filter((r) => ranks[r] !== null)
  const citationRecall =
    required.length === 0 ? 1 : found.length / required.length
  const citationMrr =
    required.length === 0
      ? 1
      : required.reduce((s, r) => s + (ranks[r] ? 1 / ranks[r]! : 0), 0) /
        required.length
  return { citationRecall, citationMrr, ranks }
}

/**
 * Metric D — open-ended claim↔evidence entailment via the Judge seam (the case
 * C's heuristic can't reach). Evidence = the claim's verified quote. FakeJudge
 * now; the real grader drops in next slice. The number stays illustrative until
 * then (recorded via the scorecard's judge id).
 */
export async function scoreSemanticFaithfulness(
  claims: EvalClaim[],
  judge: Judge,
  threshold: number = DEFAULT_THRESHOLDS.semanticFaithfulness,
): Promise<
  MetricScore & { detail: { citation: string; entailed: boolean }[] }
> {
  const detail = await Promise.all(
    claims.map(async (c) => ({
      citation: c.citation,
      entailed: await judge.entails({ claim: c.text, evidence: c.quote }),
    })),
  )
  const entailed = detail.filter((d) => d.entailed).length
  const score = detail.length === 0 ? 1 : entailed / detail.length
  return {
    pass: score >= threshold,
    score,
    reason: `${entailed}/${detail.length} claims entailed by their quote (${judge.id})`,
    detail,
  }
}

/** Mean of a numeric list, or 1 for an empty list (vacuously satisfied). */
function meanOr1(xs: number[]): number {
  return xs.length === 0 ? 1 : xs.reduce((a, b) => a + b, 0) / xs.length
}

export type ItemScore = {
  id: string
  expected: 'answer' | 'refuse'
  outcome: RefusalOutcome
  citationSpan?: MetricScore
  citationAccuracy?: MetricScore
  factFaithfulness?: MetricScore
  semanticFaithfulness?: MetricScore
  retrieval?: { citationRecall: number; citationMrr: number }
}

export type Scorecard = {
  retrieval: { citationRecall: number; citationMrr: number }
  generation: {
    citationValidity: number
    citationAccuracy: number
    factFaithfulness: number
    semanticFaithfulness: number
  }
  refusal: { precision: number; recall: number }
  counts: {
    answerable: number // golden items (expected: answer)
    noAnswer: number // no-answer items (expected: refuse)
    // answered/refused = what the pipeline DID, not whether it was right:
    // `answered` includes should-have-refused items, `refused` includes
    // over-refused items. For correctness use overRefused/shouldHaveRefused
    // (the error cells) or the refusal precision/recall above.
    answered: number
    refused: number
    overRefused: number
    shouldHaveRefused: number
  }
  judge: string
  items: ItemScore[]
}

export type ScoreDeps = { corpusText: Map<string, string>; judge: Judge }

/**
 * Score every captured output against the golden + no-answer sets and aggregate
 * into a layer-grouped scorecard (retrieve → generate → refuse guard). A–D mean
 * over ANSWERED answerable items only (a refused answerable item is an E
 * failure, not an A–D zero — layers don't contaminate); F means over ALL
 * answerable (golden-set) items (retrieval ran regardless of the answer).
 */
export async function scoreGoldenSet(
  outputs: GoldenOutput[],
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
  deps: ScoreDeps,
): Promise<Scorecard> {
  const goldenById = new Map(golden.map((g) => [g.id, g]))
  const noAnswerById = new Map(noAnswer.map((n) => [n.id, n]))
  const items: ItemScore[] = []

  const spanS: number[] = []
  const accS: number[] = []
  const factS: number[] = []
  const semS: number[] = []
  const recallS: number[] = []
  const mrrS: number[] = []

  for (const out of outputs) {
    const g = goldenById.get(out.id)
    const n = noAnswerById.get(out.id)
    if (!g && !n) continue
    const expected: 'answer' | 'refuse' = g ? 'answer' : 'refuse'
    const outcome = classifyRefusal(expected, out.answer)
    const item: ItemScore = { id: out.id, expected, outcome }

    if (g) {
      const f = scoreRetrieval(out.passages, g.requiredCitations)
      item.retrieval = {
        citationRecall: f.citationRecall,
        citationMrr: f.citationMrr,
      }
      recallS.push(f.citationRecall)
      mrrS.push(f.citationMrr)

      if (out.answer.kind === 'answered') {
        const claims = out.answer.claims
        const a = scoreCitationSpan(claims, deps.corpusText)
        const b = scoreCitationAccuracy(claims, g.requiredCitations)
        const c = scoreFactFaithfulness(out.answer.text, g.expectedFacts ?? [])
        const d = await scoreSemanticFaithfulness(claims, deps.judge)
        item.citationSpan = a
        item.citationAccuracy = b
        item.factFaithfulness = c
        item.semanticFaithfulness = d
        spanS.push(a.score)
        accS.push(b.score)
        factS.push(c.score)
        semS.push(d.score)
      }
    }
    items.push(item)
  }

  const outcomes = items.map((i) => i.outcome)
  const count = (o: RefusalOutcome) => outcomes.filter((x) => x === o).length
  const tp = count('true-refusal')
  const fp = count('over-refused')
  const fn = count('should-have-refused')

  return {
    retrieval: { citationRecall: meanOr1(recallS), citationMrr: meanOr1(mrrS) },
    // generation.* are meanOr1 over ANSWERED answerable items only — they read a
    // vacuous 1.0 when counts.answered === 0 (nothing was generated to score).
    generation: {
      citationValidity: meanOr1(spanS),
      citationAccuracy: meanOr1(accS),
      factFaithfulness: meanOr1(factS),
      semanticFaithfulness: meanOr1(semS),
    },
    refusal: {
      precision: tp + fp === 0 ? 1 : tp / (tp + fp),
      recall: tp + fn === 0 ? 1 : tp / (tp + fn),
    },
    counts: {
      answerable: items.filter((i) => i.expected === 'answer').length,
      noAnswer: items.filter((i) => i.expected === 'refuse').length,
      // Derived from matched items (not raw outputs) so the scorecard is
      // internally consistent: answered + refused === answerable + noAnswer,
      // even if a caller passes an output whose id matches neither set.
      answered: items.filter(
        (i) =>
          i.outcome === 'true-answer' || i.outcome === 'should-have-refused',
      ).length,
      refused: items.filter(
        (i) => i.outcome === 'over-refused' || i.outcome === 'true-refusal',
      ).length,
      overRefused: fp,
      shouldHaveRefused: fn,
    },
    judge: deps.judge.id,
    items,
  }
}

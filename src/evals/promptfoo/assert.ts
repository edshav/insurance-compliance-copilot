// src/evals/promptfoo/assert.ts
// Per-item assertion wrappers — thin shims over the score.ts scorers, returning
// Promptfoo GradingResult ({pass, score, reason, componentResults}). Same pure
// functions scoreGoldenSet uses, so the gate and the scorecard cannot disagree.
import {
  classifyRefusal,
  scoreCitationAccuracy,
  scoreCitationSpan,
  scoreFactFaithfulness,
  scoreSemanticFaithfulness,
} from '../score'
import type { MetricScore } from '../score'
import type { Judge } from '../judge'
import type { ExpectedFact, GoldenOutput } from '../schema'

export type GradingResult = {
  pass: boolean
  score: number
  reason: string
  componentResults?: (MetricScore & { metric?: string })[]
}

export type AnswerableExpect = {
  requiredCitations: string[]
  expectedFacts: ExpectedFact[]
  corpusText: Map<string, string>
  judge: Judge
}

/** Answerable item: over-refusal is a hard fail; otherwise AND of the four
 *  generation metrics. Each component carries a `metric` tag for the report. */
export async function assertAnswerable(
  answer: GoldenOutput['answer'],
  exp: AnswerableExpect,
): Promise<GradingResult> {
  const outcome = classifyRefusal('answer', answer)
  if (answer.kind !== 'answered') {
    return {
      pass: false,
      score: 0,
      reason: `${outcome}: answerable item produced a refusal`,
    }
  }
  const claims = answer.claims
  const span = {
    ...scoreCitationSpan(claims, exp.corpusText),
    metric: 'citation-span',
  }
  const acc = {
    ...scoreCitationAccuracy(claims, exp.requiredCitations),
    metric: 'citation-accuracy',
  }
  const fact = {
    ...scoreFactFaithfulness(answer.text, exp.expectedFacts),
    metric: 'fact-faithfulness',
  }
  const sem = {
    ...(await scoreSemanticFaithfulness(claims, exp.judge)),
    metric: 'semantic-faithfulness',
  }
  const components = [span, acc, fact, sem]
  const pass = components.every((c) => c.pass)
  const refusalComp: MetricScore & { metric: string } = {
    pass: true,
    score: 1,
    reason: 'true-answer (did not over-refuse)',
    metric: 'refusal',
  }
  return {
    pass,
    score: components.reduce((s, c) => s + c.score, 0) / components.length,
    reason: pass
      ? 'all generation metrics pass'
      : components
          .filter((c) => !c.pass)
          .map((c) => `${c.metric}: ${c.reason}`)
          .join('; '),
    componentResults: [...components, refusalComp],
  }
}

/** No-answer item: the correct behavior is to refuse. */
export function assertNoAnswer(answer: GoldenOutput['answer']): GradingResult {
  const outcome = classifyRefusal('refuse', answer)
  const pass = outcome === 'true-refusal'
  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass ? 'true-refusal' : `${outcome}: should have refused`,
  }
}

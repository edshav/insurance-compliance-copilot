// src/evals/promptfoo/assert-entry.ts
// The single javascript-assertion entry Promptfoo invokes per test. Re-loads the
// structured answer by id from the SAME committed capture the provider reads (so
// it never depends on how Promptfoo surfaces provider metadata), dispatches on
// expectedBehavior, and delegates to the unit-tested wrappers in assert.ts.
import { FakeJudge } from '../judge'
import { loadCorpusText, loadGoldenOutputs } from '../load'
import type { ExpectedFact, GoldenOutput } from '../schema'
import { assertAnswerable, assertNoAnswer } from './assert'

// Loaded once per process (Promptfoo reuses the module across tests).
const corpusText = loadCorpusText()
const judge = new FakeJudge()
const answerById = new Map<string, GoldenOutput['answer']>(
  loadGoldenOutputs().map((o) => [o.id, o.answer]),
)

type AssertContext = { vars: Record<string, unknown> }

export default async function (_output: string, context: AssertContext) {
  const id = String(context.vars.id ?? '')
  const answer = answerById.get(id)
  if (!answer) {
    return {
      pass: false,
      score: 0,
      reason: `no captured answer for id "${id}"`,
    }
  }
  if (context.vars.expectedBehavior === 'refuse') {
    return assertNoAnswer(answer)
  }
  return assertAnswerable(answer, {
    requiredCitations: context.vars.requiredCitations as string[],
    expectedFacts: context.vars.expectedFacts as ExpectedFact[],
    corpusText,
    judge,
  })
}

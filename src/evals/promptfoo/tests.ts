// src/evals/promptfoo/tests.ts
// Generates one Promptfoo test per golden item (answerable) and per no-answer
// item (refuse). Each test carries its id + expectations as vars; the assertion
// (assert-entry.ts) reads the replayed answer from metadata and scores it.
import { loadGolden, loadNoAnswer } from '../load'

export type TestCase = {
  description: string
  vars: Record<string, unknown>
  assert: { type: 'javascript'; value: string }[]
  options?: { disableVarExpansion?: boolean }
}

const ASSERT = 'file://src/evals/promptfoo/assert-entry.ts'
// Prevents Promptfoo from expanding string arrays (e.g. requiredCitations) into
// separate test combinations — each golden item must stay exactly one test case.
const OPTIONS = { disableVarExpansion: true } as const

export default function generateTests(): TestCase[] {
  const golden = loadGolden().items.map((g) => ({
    description: `answerable:${g.id}`,
    vars: {
      id: g.id,
      question: g.question,
      expectedBehavior: 'answer',
      requiredCitations: g.requiredCitations,
      expectedFacts: g.expectedFacts ?? [],
    },
    assert: [{ type: 'javascript' as const, value: ASSERT }],
    options: OPTIONS,
  }))
  const noAnswer = loadNoAnswer().items.map((n) => ({
    description: `no-answer:${n.id}`,
    vars: { id: n.id, question: n.question, expectedBehavior: 'refuse' },
    assert: [{ type: 'javascript' as const, value: ASSERT }],
    options: OPTIONS,
  }))
  return [...golden, ...noAnswer]
}

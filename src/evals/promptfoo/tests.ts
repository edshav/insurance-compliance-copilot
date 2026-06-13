// src/evals/promptfoo/tests.ts
// Generates one Promptfoo test per golden item (answerable) and per no-answer
// item (refuse). Each test carries its id + expectations as vars; the assertion
// (assert-entry.ts) reads the replayed answer from metadata and scores it.
import { loadGolden, loadNoAnswer } from '../load'

export type TestCase = {
  description: string
  vars: Record<string, unknown>
  assert: { type: 'javascript'; value: string }[]
}

const ASSERT = 'file://assert-entry.ts'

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
  }))
  const noAnswer = loadNoAnswer().items.map((n) => ({
    description: `no-answer:${n.id}`,
    vars: { id: n.id, question: n.question, expectedBehavior: 'refuse' },
    assert: [{ type: 'javascript' as const, value: ASSERT }],
  }))
  return [...golden, ...noAnswer]
}

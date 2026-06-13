import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadLabels, loadQuestions } from './load'

describe('error-analysis data artifacts', () => {
  it('questions.json conforms, is >= 30, and has unique ids', () => {
    const qs = loadQuestions()
    expect(qs.length).toBeGreaterThanOrEqual(30)
    const ids = qs.map((q) => q.id)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('no-answer questions carry no target citations', () => {
    for (const q of loadQuestions()) {
      if (q.category === 'no-answer') expect(q.targetCitations).toHaveLength(0)
    }
  })

  const labelsExist = existsSync('evals/error-analysis/labels.json')
  it.runIf(labelsExist)(
    'labels.json conforms and references real question ids',
    () => {
      const labels = loadLabels()
      const ids = new Set(loadQuestions().map((q) => q.id))
      for (const l of labels.labels) expect(ids.has(l.traceId)).toBe(true)
    },
  )
})

import { describe, expect, it } from 'vitest'
import { loadLabels, loadQuestions, loadTraces } from './load'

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

  // Round-trips the committed traces.ndjson through the (strict) capturedTrace
  // schema — the standing guard against a projection regression or a hand-edit
  // writing a malformed trace. Unconditional: the artifacts are committed, so a
  // missing/moved file must fail loudly, not silently skip.
  it('traces.ndjson conforms and has one trace per captured question id', () => {
    const traces = loadTraces()
    const questionIds = new Set(loadQuestions().map((q) => q.id))
    const traceIds = traces.map((t) => t.traceId)
    expect(new Set(traceIds).size).toBe(traceIds.length) // unique
    for (const t of traces) expect(questionIds.has(t.questionId)).toBe(true)
  })

  it('every captured trace has exactly one human label, and vice versa', () => {
    const labelIds = loadLabels().labels.map((l) => l.traceId)
    const traceIds = loadTraces().map((t) => t.traceId)
    expect(new Set(labelIds).size).toBe(labelIds.length) // no duplicate labels
    expect(new Set(labelIds)).toEqual(new Set(traceIds)) // full bijection
  })
})

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  loadCorpusCitations,
  loadGolden,
  loadLabels,
  loadNoAnswer,
  loadQuestions,
  loadSources,
  loadTraces,
} from './load'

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

describe('golden-set loaders', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'golden-'))
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  it('loadGolden parses a well-formed file', () => {
    const p = join(tmp, 'golden.json')
    writeFileSync(
      p,
      JSON.stringify({
        curatedAt: '2026-06-13T00:00:00.000Z',
        curatedBy: 'agent',
        humanAudited: false,
        corpusCommit: 'abc1234',
        sources: 'sources.json @ abc1234',
        items: [
          {
            id: 'g-ack-timeline',
            question: 'q?',
            expectedBehavior: 'answer',
            referenceAnswer: 'a',
            requiredCitations: ['10 CCR § 2695.5(e)(1)'],
            category: 'single-section',
            provenance: {
              report: 'enacted-text',
              enactedText: ['10 CCR § 2695.5(e)(1)'],
            },
          },
        ],
      }),
    )
    expect(loadGolden(p).items[0].id).toBe('g-ack-timeline')
  })

  it('loadNoAnswer parses a well-formed file', () => {
    const p = join(tmp, 'no-answer.json')
    writeFileSync(
      p,
      JSON.stringify({
        curatedAt: '2026-06-13T00:00:00.000Z',
        curatedBy: 'agent',
        humanAudited: false,
        corpusCommit: 'abc1234',
        sources: 'sources.json @ abc1234',
        items: [
          {
            id: 'na-ny-reg-64',
            question: 'q?',
            expectedBehavior: 'refuse',
            refusalRationale: 'r',
            outOfScopeKind: 'other-state',
          },
        ],
      }),
    )
    expect(loadNoAnswer(p).items[0].outOfScopeKind).toBe('other-state')
  })

  it('loadSources parses a manifest array', () => {
    const p = join(tmp, 'sources.json')
    writeFileSync(
      p,
      JSON.stringify([
        { id: 'mcr-1', title: 'T', url: 'https://www.insurance.ca.gov/x.pdf' },
      ]),
    )
    expect(loadSources(p)[0].id).toBe('mcr-1')
  })

  it('loadCorpusCitations collects section citations from the structured tree', () => {
    const cites = loadCorpusCitations()
    expect(cites.has('10 CCR § 2695.5(e)(1)')).toBe(true)
    expect(cites.has('10 CCR § 2695.7(b)')).toBe(true)
  })
})

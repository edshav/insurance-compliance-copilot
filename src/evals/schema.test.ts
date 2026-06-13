import { describe, expect, it } from 'vitest'
import {
  bootstrapQuestionSchema,
  captureMetaSchema,
  capturedTraceSchema,
  labelsFileSchema,
} from './schema'

const meta = {
  capturedAt: '2026-06-12T00:00:00.000Z',
  corpusCommit: 'abc1234',
  adapters: {
    embedder: '@cf/baai/bge-m3',
    reranker: '@cf/baai/bge-reranker-base',
    generator: '@cf/meta/llama-3.1-8b-instruct-fast',
    loopReasoner: '@cf/meta/llama-3.1-8b-instruct-fast',
  },
}

describe('evals schemas', () => {
  it('accepts a well-formed bootstrap question', () => {
    const q = bootstrapQuestionSchema.parse({
      id: 'q-ack-timeline',
      text: 'How many days to acknowledge a claim?',
      category: 'single-section',
      targetCitations: ['10 CCR § 2695.5(e)(1)'],
    })
    expect(q.id).toBe('q-ack-timeline')
  })

  it('accepts an ok trace (answer+route+passages, no error)', () => {
    const t = capturedTraceSchema.parse({
      traceId: 'q1',
      questionId: 'q1',
      question: 'q?',
      provenance: meta,
      route: { complexity: 'cheap', signals: [], iterations: 1 },
      answer: { kind: 'refused', reason: 'no_retrieval' },
      passages: [],
    })
    expect(t.traceId).toBe('q1')
  })

  it('accepts a failed trace (error, no answer)', () => {
    const t = capturedTraceSchema.parse({
      traceId: 'q2',
      questionId: 'q2',
      question: 'q?',
      provenance: meta,
      error: 'retrieve threw',
    })
    expect(t.error).toBe('retrieve threw')
  })

  it('rejects a trace with both answer and error', () => {
    expect(() =>
      capturedTraceSchema.parse({
        traceId: 'q3',
        questionId: 'q3',
        question: 'q?',
        provenance: meta,
        answer: { kind: 'refused', reason: 'no_retrieval' },
        error: 'boom',
      }),
    ).toThrow()
  })

  it('rejects an ok trace missing route or passages', () => {
    expect(() =>
      capturedTraceSchema.parse({
        traceId: 'q4',
        questionId: 'q4',
        question: 'q?',
        provenance: meta,
        route: { complexity: 'cheap', signals: [], iterations: 1 },
        answer: { kind: 'refused', reason: 'no_retrieval' },
        // passages omitted — an ok trace must carry its evidence set
      }),
    ).toThrow()
  })

  it('rejects an answered trace with no supporting passages', () => {
    expect(() =>
      capturedTraceSchema.parse({
        traceId: 'q5',
        questionId: 'q5',
        question: 'q?',
        provenance: meta,
        route: { complexity: 'cheap', signals: [], iterations: 1 },
        answer: {
          kind: 'answered',
          text: 'Yes.',
          claims: [
            {
              text: 'Yes.',
              citation: 'x',
              quote: 'fifteen days',
              chunkId: 'c1',
            },
          ],
        },
        passages: [], // answered-with-zero-evidence is the hallucination case
      }),
    ).toThrow()
  })

  it('rejects a failed trace that also carries route or passages', () => {
    expect(() =>
      capturedTraceSchema.parse({
        traceId: 'q6',
        questionId: 'q6',
        question: 'q?',
        provenance: meta,
        route: { complexity: 'cheap', signals: [], iterations: 1 },
        error: 'boom', // a failed trace is just the error — no partial state
      }),
    ).toThrow()
  })

  it('rejects a question with an empty-string target citation', () => {
    expect(() =>
      bootstrapQuestionSchema.parse({
        id: 'q-empty-cite',
        text: 'q?',
        category: 'single-section',
        targetCitations: [''],
      }),
    ).toThrow()
  })

  it('rejects capture provenance with an empty corpusCommit', () => {
    expect(() =>
      captureMetaSchema.parse({ ...meta, corpusCommit: '' }),
    ).toThrow()
  })

  it('requires labeler to be the literal "human"', () => {
    expect(() =>
      labelsFileSchema.parse({
        labeledAt: '2026-06-12',
        labeler: 'gpt',
        capture: 'traces.ndjson',
        labels: [],
      }),
    ).toThrow()
  })
})

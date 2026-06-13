import { describe, expect, it } from 'vitest'
import {
  bootstrapQuestionSchema,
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

import { describe, expect, it } from 'vitest'
import type { AgenticResult } from '#/retrieval'
import { captureTraces, summarizeTraces } from './capture'
import { capturedTraceSchema } from './schema'
import type { BootstrapQuestion, CaptureMeta, CapturedTrace } from './schema'

const meta: CaptureMeta = {
  capturedAt: '2026-06-12T00:00:00.000Z',
  corpusCommit: 'testsha',
  adapters: {
    embedder: 'fake',
    reranker: 'fake',
    generator: 'fake',
    loopReasoner: 'fake',
  },
}

const questions: BootstrapQuestion[] = [
  {
    id: 'q-ok',
    text: 'answerable?',
    category: 'single-section',
    targetCitations: ['10 CCR § 2695.5'],
  },
  { id: 'q-boom', text: 'throws?', category: 'no-answer', targetCitations: [] },
]

describe('captureTraces', () => {
  it('projects an answered AgenticResult into an ok CapturedTrace', async () => {
    const result: AgenticResult = {
      answer: {
        kind: 'answered',
        answer: 'Yes.',
        claims: [
          {
            text: 'Yes.',
            citation: '10 CCR § 2695.5(e)(1)',
            quote: 'fifteen',
            chunkId: 'c1',
          },
        ],
      },
      passages: [
        {
          chunkId: 'c1',
          citation: '10 CCR § 2695.5(e)(1)',
          heading: 'Duties',
          text: 'fifteen calendar days',
          rerankScore: 1.2,
          sourceUrl: 'https://example.gov',
        },
      ],
      route: { complexity: 'cheap', signals: [] },
      iterations: 1,
    }
    const traces = await captureTraces([questions[0]], async () => result, meta)
    expect(traces).toHaveLength(1)
    const t = capturedTraceSchema.parse(traces[0]) // shape is valid
    expect(t.traceId).toBe('q-ok')
    expect(t.error).toBeUndefined()
    expect(t.answer?.kind).toBe('answered')
    expect(t.route?.iterations).toBe(1)
  })

  it('captures a thrown pipeline call as error without aborting the batch', async () => {
    const run = async (q: string): Promise<AgenticResult> => {
      if (q === 'throws?') throw new Error('retrieve failed')
      return {
        answer: { kind: 'refused', reason: 'no_retrieval' },
        passages: [],
        route: { complexity: 'cheap', signals: [] },
        iterations: 1,
      }
    }
    const traces = await captureTraces(questions, run, meta)
    expect(traces).toHaveLength(2)
    const boom = traces.find((t) => t.traceId === 'q-boom')
    expect(boom?.error).toBe('retrieve failed')
    expect(boom?.answer).toBeUndefined()
    capturedTraceSchema.parse(boom) // error-shape still valid
  })
})

describe('summarizeTraces', () => {
  const okTrace = (
    id: string,
    complexity: 'cheap' | 'complex',
    kind: 'answered' | 'refused',
  ): CapturedTrace => ({
    traceId: id,
    questionId: id,
    question: 'q?',
    provenance: meta,
    route: { complexity, signals: [], iterations: 1 },
    answer:
      kind === 'answered'
        ? {
            kind: 'answered',
            text: 'Yes.',
            claims: [
              { text: 'Yes.', citation: 'x', quote: 'fifteen', chunkId: 'c1' },
            ],
          }
        : { kind: 'refused', reason: 'no_retrieval' },
    passages:
      kind === 'answered'
        ? [
            {
              chunkId: 'c1',
              citation: 'x',
              heading: null,
              text: 't',
              rerankScore: 1,
              sourceUrl: 'u',
            },
          ]
        : [],
  })
  const errTrace = (id: string): CapturedTrace => ({
    traceId: id,
    questionId: id,
    question: 'q?',
    provenance: meta,
    error: 'boom',
  })

  it('counts each bucket directly (cheap is not derived by subtraction)', () => {
    const traces = [
      okTrace('a', 'cheap', 'answered'),
      okTrace('b', 'cheap', 'refused'),
      okTrace('c', 'complex', 'refused'),
      errTrace('d'),
    ]
    expect(summarizeTraces(traces)).toEqual({
      total: 4,
      answered: 1,
      refused: 2,
      errored: 1,
      cheap: 2,
      complex: 1,
    })
  })
})

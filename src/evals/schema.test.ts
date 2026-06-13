import { describe, expect, it } from 'vitest'
import {
  bootstrapQuestionSchema,
  captureMetaSchema,
  capturedTraceSchema,
  goldenItemSchema,
  goldenOutputSchema,
  goldenSetFileSchema,
  labelsFileSchema,
  noAnswerItemSchema,
  reportSourceSchema,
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

  const goldenItem = {
    id: 'g-ack-timeline',
    question:
      'How many calendar days does an insurer have to acknowledge receipt of a claim?',
    expectedBehavior: 'answer',
    referenceAnswer:
      'An insurer must acknowledge receipt of a claim within 15 calendar days of receiving notice of the claim.',
    requiredCitations: ['10 CCR § 2695.5(e)(1)'],
    expectedFacts: [
      {
        key: 'acknowledgement_days',
        value: 15,
        unit: 'calendar days',
        citation: '10 CCR § 2695.5(e)(1)',
      },
    ],
    category: 'single-section',
    provenance: {
      report: 'enacted-text',
      enactedText: ['10 CCR § 2695.5(e)(1)'],
    },
    regressionOf: 'q-ack-timeline',
  }

  it('accepts a well-formed golden item', () => {
    const g = goldenItemSchema.parse(goldenItem)
    expect(g.requiredCitations).toContain('10 CCR § 2695.5(e)(1)')
  })

  it('rejects a golden item whose expectedFact citation is not in requiredCitations', () => {
    expect(() =>
      goldenItemSchema.parse({
        ...goldenItem,
        expectedFacts: [
          {
            key: 'acknowledgement_days',
            value: 15,
            citation: '10 CCR § 2695.7(b)',
          },
        ],
      }),
    ).toThrow()
  })

  it('rejects a golden item with empty requiredCitations', () => {
    expect(() =>
      goldenItemSchema.parse({ ...goldenItem, requiredCitations: [] }),
    ).toThrow()
  })

  it('accepts a well-formed no-answer item', () => {
    const na = noAnswerItemSchema.parse({
      id: 'na-ny-reg-64',
      question:
        'What does New York Regulation 64 require for property-claim acknowledgement timelines?',
      expectedBehavior: 'refuse',
      refusalRationale:
        'New York regulation — outside the CA claims-handling corpus.',
      outOfScopeKind: 'other-state',
      regressionOf: 'q-ny-reg-64',
    })
    expect(na.outOfScopeKind).toBe('other-state')
  })

  it('rejects a no-answer item carrying requiredCitations (strict)', () => {
    expect(() =>
      noAnswerItemSchema.parse({
        id: 'na-bad',
        question: 'q?',
        expectedBehavior: 'refuse',
        refusalRationale: 'r',
        outOfScopeKind: 'federal',
        requiredCitations: ['10 CCR § 2695.5(e)(1)'],
      }),
    ).toThrow()
  })

  it('accepts a golden-set file wrapper and requires curatedBy "agent"', () => {
    const file = goldenSetFileSchema(goldenItemSchema).parse({
      curatedAt: '2026-06-13T00:00:00.000Z',
      curatedBy: 'agent',
      humanAudited: false,
      corpusCommit: 'abc1234',
      sources: 'sources.json @ abc1234',
      items: [goldenItem],
    })
    expect(file.humanAudited).toBe(false)
    expect(() =>
      goldenSetFileSchema(goldenItemSchema).parse({
        curatedAt: 'x',
        curatedBy: 'human',
        humanAudited: true,
        corpusCommit: 'abc1234',
        sources: 's',
        items: [],
      }),
    ).toThrow()
  })

  it('accepts a well-formed report source', () => {
    const s = reportSourceSchema.parse({
      id: 'mcr-example-2022',
      title: 'Market Conduct Examination Report — Example Insurance Co.',
      url: 'https://www.insurance.ca.gov/example.pdf',
      retrievedDate: '2026-06-13',
      sha256: 'a'.repeat(64),
    })
    expect(s.id).toBe('mcr-example-2022')
  })
})

describe('goldenOutputSchema', () => {
  it('accepts an answered output with claims + passages', () => {
    const ok = goldenOutputSchema.safeParse({
      id: 'g-ack',
      question: 'ack?',
      answer: {
        kind: 'answered',
        text: 'within 15 days',
        claims: [
          {
            text: 'within 15 days',
            citation: '10 CCR § 2695.5(e)(1)',
            quote: 'q',
            chunkId: 'c',
          },
        ],
      },
      passages: [
        {
          chunkId: 'c',
          citation: '10 CCR § 2695.5(e)(1)',
          heading: null,
          text: 't',
          rerankScore: 1,
          sourceUrl: 'https://x.test',
        },
      ],
    })
    expect(ok.success).toBe(true)
  })

  it('accepts a refused output', () => {
    const ok = goldenOutputSchema.safeParse({
      id: 'na-ny',
      question: 'NY?',
      answer: { kind: 'refused', reason: 'no_retrieval' },
      passages: [],
    })
    expect(ok.success).toBe(true)
  })
})

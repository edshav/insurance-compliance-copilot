// src/retrieval/loop/orchestrate.events.test.ts
import { describe, expect, it } from 'vitest'
import type { RetrievedChunk } from '../store/types'
import type { FusedHit } from '../retrieve/rrf'
import type { GroundedAnswer } from '../generate/types'
import type { LoopReasoner } from './reasoner/types'
import type { PipelineStep } from '../events'
import { answerQuestion } from './orchestrate'

function hit(chunkId: string, rerankScore = 0.9): FusedHit {
  const chunk: RetrievedChunk = {
    chunkId,
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.7',
    subsectionPath: [],
    citation: `10 CCR § ${chunkId}`,
    heading: null,
    contextPrefix: '',
    body: `body of ${chunkId}`,
    charCount: 10,
    source: {
      url: 'https://example.test',
      retrievedDate: '2026-06-09',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.7',
      sourceDocVersion: '1',
    },
  }
  return { chunk, rank: 1, rerankScore, rrfScore: 0.5, arms: ['dense'] }
}

const answered: GroundedAnswer = { kind: 'answered', answer: 'ok', claims: [] }
const genStub = async (): Promise<GroundedAnswer> => answered

describe('answerQuestion onStep emission', () => {
  it('cheap path: route then a single retrieve', async () => {
    const steps: PipelineStep[] = []
    await answerQuestion(
      'Within how many days must an insurer acknowledge a claim?',
      {
        retrieve: async () => [hit('a'), hit('b')],
        generate: genStub,
        reasoner: {
          id: 'x',
          async plan() {
            throw new Error('cheap path must not plan')
          },
          async assess() {
            throw new Error('cheap path must not assess')
          },
        } satisfies LoopReasoner,
      },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([
      { type: 'route', complexity: 'cheap', signals: [] },
      { type: 'retrieve', round: 1, found: 2, total: 2 },
    ])
  })

  it('complex path: route, plan, retrieve rounds, and an assess per round', async () => {
    const steps: PipelineStep[] = []
    let assessCalls = 0
    const reasoner: LoopReasoner = {
      id: 'x',
      async plan() {
        return { queries: ['q1', 'q2'] }
      },
      async assess() {
        assessCalls += 1
        // round 1 → insufficient with one follow-up; round 2 → sufficient.
        return assessCalls === 1
          ? { sufficient: false, followups: ['q3'] }
          : { sufficient: true, followups: [] }
      },
    }
    await answerQuestion(
      'Compare the deadline in 2695.5 with the decision deadline in 2695.7.',
      {
        retrieve: async (q) => [hit(`${q}-hit`)],
        generate: genStub,
        reasoner,
      },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([
      {
        type: 'route',
        complexity: 'complex',
        signals: ['multiple-sections', 'comparison'],
      },
      { type: 'plan', queries: 2 },
      { type: 'retrieve', round: 1, found: 2, total: 2 },
      { type: 'assess', sufficient: false, followups: 1 },
      { type: 'retrieve', round: 2, found: 1, total: 3 },
      { type: 'assess', sufficient: true, followups: 0 },
    ])
  })

  it('omitting onStep is a no-op (existing callers unchanged)', async () => {
    const out = await answerQuestion('acknowledge a claim deadline?', {
      retrieve: async () => [hit('a')],
      generate: genStub,
      reasoner: {
        id: 'x',
        async plan() {
          throw new Error('no')
        },
        async assess() {
          throw new Error('no')
        },
      } satisfies LoopReasoner,
    })
    expect(out.answer).toEqual(answered)
  })
})

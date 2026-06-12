// src/retrieval/loop/orchestrate.test.ts
import { describe, expect, it } from 'vitest'
import type { RetrievedChunk } from '../store/types'
import type { FusedHit } from '../retrieve/rrf'
import type { GroundedAnswer } from '../generate/types'
import type { LoopReasoner } from './reasoner/types'
import { FakeLoopReasoner } from './reasoner/fake'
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

function recordingRetrieve(table: Record<string, FusedHit[]>) {
  const calls: string[] = []
  return {
    calls,
    fn: async (q: string): Promise<FusedHit[]> => {
      calls.push(q)
      return table[q] ?? []
    },
  }
}

function capturingGenerate(result: GroundedAnswer = answered) {
  const captured: { hits: FusedHit[] | null } = { hits: null }
  return {
    captured,
    fn: async (_q: string, hits: FusedHit[]): Promise<GroundedAnswer> => {
      captured.hits = hits
      return result
    },
  }
}

const unusedReasoner: LoopReasoner = {
  id: 'unused',
  async plan() {
    throw new Error('plan should not be called on the cheap path')
  },
  async assess() {
    throw new Error('assess should not be called on the cheap path')
  },
}

describe('answerQuestion', () => {
  it('cheap path: routes a single-clause query straight to retrieve+generate, no loop', async () => {
    const q = 'When must an insurer acknowledge a claim?'
    const r = recordingRetrieve({ [q]: [hit('c1')] })
    const g = capturingGenerate()
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: g.fn,
      reasoner: unusedReasoner,
    })
    expect(out.route.complexity).toBe('cheap')
    expect(out.iterations).toBe(1)
    expect(r.calls).toEqual([q])
    expect(out.answer).toBe(answered)
  })

  it('complex path: decomposes via plan, accumulates + dedupes hits, then generates', async () => {
    const r = recordingRetrieve({
      'q-a': [hit('A', 0.5)],
      'q-b': [hit('A', 0.9), hit('B', 0.7)],
    })
    const g = capturingGenerate()
    const reasoner: LoopReasoner = {
      id: 'decompose',
      async plan() {
        return { queries: ['q-a', 'q-b'] }
      },
      async assess() {
        return { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion('Compare 2695.5 and 2695.7 duties', {
      retrieve: r.fn,
      generate: g.fn,
      reasoner,
    })
    expect(out.route.complexity).toBe('complex')
    expect(r.calls).toEqual(['q-a', 'q-b'])
    const ids = g.captured.hits!.map((h) => h.chunk.chunkId)
    expect(ids).toEqual(['A', 'B'])
    expect(g.captured.hits![0].rerankScore).toBe(0.9)
  })

  it('complex path: loops on insufficiency until sufficient (iterations counts rounds)', async () => {
    const q = 'How do 2695.5 and 2695.7 differ?'
    const r = recordingRetrieve({ [q]: [hit('A')], followup: [hit('B')] })
    const g = capturingGenerate()
    let assessCalls = 0
    const reasoner: LoopReasoner = {
      id: 'followup-once',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        assessCalls += 1
        return assessCalls === 1
          ? { sufficient: false, followups: ['followup'] }
          : { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: g.fn,
      reasoner,
    })
    expect(out.iterations).toBe(2)
    expect(r.calls).toEqual([q, 'followup'])
    // No .sort(): topHits must return them in rerank order (chunkId tiebreaker
    // at equal scores), so this also locks the deterministic ordering contract.
    expect(g.captured.hits!.map((h) => h.chunk.chunkId)).toEqual(['A', 'B'])
  })

  it('complex path: stops at maxIterations even if never sufficient', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({
      [q]: [hit('A')],
      f1: [hit('B')],
      f2: [hit('C')],
      f3: [hit('D')],
    })
    let n = 0
    const reasoner: LoopReasoner = {
      id: 'never',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        n += 1
        return { sufficient: false, followups: [`f${n}`] }
      },
    }
    const out = await answerQuestion(
      q,
      { retrieve: r.fn, generate: capturingGenerate().fn, reasoner },
      { maxIterations: 3 },
    )
    expect(out.iterations).toBe(3)
    expect(r.calls).toEqual([q, 'f1', 'f2'])
  })

  it('complex path: no-progress guard stops when a follow-up adds no new chunks', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({ [q]: [hit('A')], seen: [hit('A')] })
    const reasoner: LoopReasoner = {
      id: 'no-progress',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        return { sufficient: false, followups: ['seen'] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: capturingGenerate().fn,
      reasoner,
    })
    expect(out.iterations).toBe(2)
    expect(r.calls).toEqual([q, 'seen'])
  })

  it('complex path: empty plan falls back to retrieving the original query', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({ [q]: [hit('A')] })
    const reasoner: LoopReasoner = {
      id: 'empty-plan',
      async plan() {
        return { queries: [] }
      },
      async assess() {
        return { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: capturingGenerate().fn,
      reasoner,
    })
    expect(r.calls).toEqual([q])
    expect(out.route.complexity).toBe('complex')
  })

  it('passes a refusal straight through with the route + iteration count', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({ [q]: [hit('A')] })
    const refusal: GroundedAnswer = {
      kind: 'refused',
      reason: 'no_verified_claims',
    }
    const reasoner: LoopReasoner = {
      id: 'suff',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        return { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: capturingGenerate(refusal).fn,
      reasoner,
    })
    expect(out.answer).toEqual(refusal)
    expect(out.route.complexity).toBe('complex')
    expect(out.iterations).toBe(1)
  })
})

const evidenceHit = (chunkId: string, score: number): FusedHit => ({
  chunk: {
    chunkId,
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.5',
    subsectionPath: ['e'],
    citation: '10 CCR § 2695.5(e)',
    heading: null,
    contextPrefix: 'ctx',
    body: `body of ${chunkId}`,
    charCount: 16,
    source: {
      url: `https://law.test/${chunkId}`,
      retrievedDate: '2026-06-01',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: 'v1',
    },
  },
  rank: 1,
  rrfScore: 0.5,
  arms: ['dense'],
  rerankScore: score,
})

describe('evidence passages on the result', () => {
  const answered: GroundedAnswer = { kind: 'answered', answer: 'a', claims: [] }

  it('cheap path returns the retrieved hits as passages', async () => {
    const hits = [evidenceHit('c1', 2), evidenceHit('c2', 1)]
    const result = await answerQuestion(
      'what is the acknowledgement deadline?',
      {
        retrieve: async () => hits,
        generate: async () => answered,
        reasoner: new FakeLoopReasoner(),
      },
    )
    expect(result.passages.map((p) => p.chunkId)).toEqual(['c1', 'c2'])
    expect(result.passages[0].sourceUrl).toBe('https://law.test/c1')
  })

  it('loop path returns the capped accumulated evidence handed to generate', async () => {
    const result = await answerQuestion(
      'Compare 2695.5 versus 2695.7 deadlines',
      {
        retrieve: async () => [evidenceHit('low', 1), evidenceHit('high', 2)],
        generate: async () => answered,
        reasoner: new FakeLoopReasoner({ mode: 'decompose' }),
      },
      { contextCap: 1 },
    )
    // cap bites: two hits accumulated, only the best-scored survives
    expect(result.passages.map((p) => p.chunkId)).toEqual(['high'])
    expect(result.passages[0].sourceUrl).toBe('https://law.test/high')
  })
})

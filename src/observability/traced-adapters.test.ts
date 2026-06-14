import { trace } from '@opentelemetry/api'
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Embedder, Generator, LoopReasoner, Reranker } from '#/retrieval'
import type { DiffProposer } from '#/workbench'
import {
  TracedDiffProposer,
  TracedEmbedder,
  TracedGenerator,
  TracedLoopReasoner,
  TracedReranker,
} from './traced-adapters'

const exporter = new InMemorySpanExporter()
beforeAll(() => {
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    }),
  )
})
afterAll(() => trace.disable())
beforeEach(() => exporter.reset())

const fakeEmbedder: Embedder = {
  id: 'fake-embed',
  dim: 3,
  embed: async () => [[0, 0, 0]],
}
const fakeReranker: Reranker = {
  id: 'fake-rerank',
  rerank: async () => [{ index: 0, score: 0.9 }],
}

describe('TracedEmbedder', () => {
  it('emits an embed_query span with model + delegates', async () => {
    const out = await new TracedEmbedder(fakeEmbedder).embed(['q'], 'query')
    expect(out).toEqual([[0, 0, 0]])
    const [span] = exporter.getFinishedSpans()
    expect(span.name).toBe('embed_query')
    expect(span.attributes['gen_ai.request.model']).toBe('fake-embed')
    expect(span.attributes['gen_ai.operation.name']).toBe('embeddings')
  })
  it('preserves id + dim getters', () => {
    const t = new TracedEmbedder(fakeEmbedder)
    expect(t.id).toBe('fake-embed')
    expect(t.dim).toBe(3)
  })
})

describe('TracedReranker', () => {
  it('emits a rerank span with document/result counts', async () => {
    const out = await new TracedReranker(fakeReranker).rerank(
      'q',
      ['a', 'b'],
      1,
    )
    expect(out).toHaveLength(1)
    const [span] = exporter.getFinishedSpans()
    expect(span.name).toBe('rerank')
    expect(span.attributes['rerank.document_count']).toBe(2)
    expect(span.attributes['rerank.result_count']).toBe(1)
  })
})

const fakeGenerator: Generator = {
  id: 'fake-gen',
  generate: async () => ({ refused: false, claims: [] }),
}
const fakeReasoner: LoopReasoner = {
  id: 'fake-reason',
  plan: async () => ({ queries: ['a', 'b'] }),
  assess: async () => ({ sufficient: true, followups: [] }),
}

describe('TracedGenerator', () => {
  it('emits a generate span recording the refusal flag', async () => {
    await new TracedGenerator(fakeGenerator).generate({
      query: 'q',
      passages: [],
    })
    const [span] = exporter.getFinishedSpans()
    expect(span.name).toBe('generate')
    expect(span.attributes['gen_ai.response.refused']).toBe(false)
  })
})

describe('TracedLoopReasoner', () => {
  it('emits plan + assess spans', async () => {
    const t = new TracedLoopReasoner(fakeReasoner)
    await t.plan('q')
    await t.assess('q', [])
    const names = exporter.getFinishedSpans().map((s) => s.name)
    expect(names).toEqual(['plan', 'assess'])
  })
})

const fakeProposer: DiffProposer = {
  id: 'fake-propose',
  propose: async () => ({ revisedClauseText: 'x', rationale: 'y' }),
}

describe('TracedDiffProposer', () => {
  it('emits a propose_diff chat span with model + delegates', async () => {
    const out = await new TracedDiffProposer(fakeProposer).propose({
      clauseRef: 'r',
      clauseText: 'c',
      passages: [],
    })
    expect(out).toEqual({ revisedClauseText: 'x', rationale: 'y' })
    const [span] = exporter.getFinishedSpans()
    expect(span.name).toBe('propose_diff')
    expect(span.attributes['gen_ai.operation.name']).toBe('chat')
    expect(span.attributes['gen_ai.request.model']).toBe('fake-propose')
  })
  it('preserves the id getter', () => {
    const t = new TracedDiffProposer(fakeProposer)
    expect(t.id).toBe('fake-propose')
  })
})

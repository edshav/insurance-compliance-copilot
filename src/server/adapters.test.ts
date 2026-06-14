import { describe, expect, it, vi } from 'vitest'
import { buildPipelineAdapters, buildProposer } from './adapters'
import type { ServiceEnv } from './env'
import type { AiRunner } from '#/retrieval'
import type { ProposeContext } from '#/workbench'

function cfgWith(
  run: ReturnType<typeof vi.fn>,
  gatewayId?: string,
): ServiceEnv {
  return {
    ai: { run } as AiRunner,
    connectionString: '',
    fake: false,
    gatewayId,
  }
}

describe('buildPipelineAdapters gateway routing', () => {
  it('routes the binding through the gateway when gatewayId is set', async () => {
    const run = vi.fn().mockResolvedValue({ data: [[0.1, 0.2]] })
    const { embedder } = buildPipelineAdapters(cfgWith(run, 'icc'))
    await embedder.embed(['q'], 'query')
    expect(run).toHaveBeenCalledWith(
      '@cf/baai/bge-m3',
      { text: ['q'] },
      { gateway: { id: 'icc' } },
    )
  })

  it('calls the binding directly when gatewayId is unset', async () => {
    const run = vi.fn().mockResolvedValue({ data: [[0.1, 0.2]] })
    const { embedder } = buildPipelineAdapters(cfgWith(run))
    await embedder.embed(['q'], 'query')
    expect(run).toHaveBeenCalledWith('@cf/baai/bge-m3', { text: ['q'] })
  })
})

describe('buildProposer gateway routing', () => {
  const ctx: ProposeContext = {
    clauseRef: '§1',
    clauseText: 'x',
    passages: [
      {
        chunkId: 'c1',
        citation: 'cit',
        heading: null,
        text: 't',
        sourceUrl: 'https://law.test/c1',
      },
    ],
  }
  const good = { response: { revisedClauseText: 'y', rationale: 'r' } }

  it('routes the proposer through the gateway when gatewayId is set', async () => {
    const run = vi.fn().mockResolvedValue(good)
    const proposer = buildProposer(cfgWith(run, 'icc'))
    await proposer.propose(ctx)
    expect(run).toHaveBeenCalledWith(
      '@cf/meta/llama-3.1-8b-instruct-fast',
      expect.objectContaining({ max_tokens: 1024 }),
      { gateway: { id: 'icc' } },
    )
  })

  it('calls the proposer binding directly when gatewayId is unset', async () => {
    const run = vi.fn().mockResolvedValue(good)
    const proposer = buildProposer(cfgWith(run))
    await proposer.propose(ctx)
    expect(run).toHaveBeenCalledWith(
      '@cf/meta/llama-3.1-8b-instruct-fast',
      expect.objectContaining({ max_tokens: 1024 }),
    )
  })
})

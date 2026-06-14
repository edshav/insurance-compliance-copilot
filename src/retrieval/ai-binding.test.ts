import { describe, expect, it, vi } from 'vitest'
import { withGateway } from './ai-binding'
import type { AiRunner } from './ai-binding'

describe('withGateway', () => {
  it('injects the gateway id as the third arg of run()', async () => {
    const run = vi.fn().mockResolvedValue({ ok: true })
    const wrapped = withGateway({ run }, 'icc')
    await wrapped.run('@cf/model', { text: ['q'] })
    expect(run).toHaveBeenCalledWith(
      '@cf/model',
      { text: ['q'] },
      { gateway: { id: 'icc' } },
    )
  })

  it('merges caller options and forces the gateway id (id wins, sibling fields survive)', async () => {
    const run = vi.fn().mockResolvedValue({})
    const wrapped = withGateway({ run }, 'icc')
    // Cast simulates a future seam-widening (e.g. skipCache) — the runtime merge
    // must not destroy fields the narrow AiGatewayOptions does not yet model.
    const opts = {
      gateway: { id: 'stale', skipCache: true },
    } as unknown as Parameters<AiRunner['run']>[2]
    await wrapped.run('m', {}, opts)
    expect(run).toHaveBeenCalledWith(
      'm',
      {},
      {
        gateway: { id: 'icc', skipCache: true },
      },
    )
  })

  it('passes model and inputs through unchanged and returns the inner result', async () => {
    const run = vi.fn().mockResolvedValue({ data: [[1, 2]] })
    const wrapped = withGateway({ run }, 'icc')
    const out = await wrapped.run('m', { a: 1 })
    expect(out).toEqual({ data: [[1, 2]] })
  })

  it('propagates a rejected inner run() (no swallowing)', async () => {
    const run = vi.fn().mockRejectedValue(new Error('boom'))
    const wrapped = withGateway({ run }, 'icc')
    await expect(wrapped.run('m', {})).rejects.toThrow('boom')
  })
})

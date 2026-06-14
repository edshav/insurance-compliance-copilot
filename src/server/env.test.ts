import { describe, expect, it } from 'vitest'
import { serviceEnv } from './env'
import type { WorkerEnv } from './env'

function workerEnv(aiGatewayId: string): WorkerEnv {
  return {
    AI: {},
    HYPERDRIVE: { connectionString: 'postgres://x' },
    FAKE_AI: '',
    AI_GATEWAY_ID: aiGatewayId,
  }
}

describe('serviceEnv', () => {
  it('maps a non-empty AI_GATEWAY_ID to gatewayId', () => {
    expect(serviceEnv(workerEnv('icc')).gatewayId).toBe('icc')
  })

  it('maps an empty AI_GATEWAY_ID to undefined (no-op routing)', () => {
    expect(serviceEnv(workerEnv('')).gatewayId).toBeUndefined()
  })
})

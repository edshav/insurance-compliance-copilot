import { describe, expect, it } from 'vitest'
import { enforceRateLimit, rateLimitKey } from './rate-limit'

describe('rateLimitKey', () => {
  it('is route-first', () => {
    expect(rateLimitKey('/api/answer', '1.2.3.4')).toBe('/api/answer:1.2.3.4')
  })
})

describe('enforceRateLimit', () => {
  it('no-ops (returns null) when the limiter is undefined', async () => {
    expect(await enforceRateLimit(undefined, '/api/answer', 'ip')).toBeNull()
  })

  it('returns null when under the limit', async () => {
    const limiter = { limit: async () => ({ success: true }) }
    expect(await enforceRateLimit(limiter, '/api/answer', 'ip')).toBeNull()
  })

  it('returns a 429 when over the limit', async () => {
    const limiter = { limit: async () => ({ success: false }) }
    const res = await enforceRateLimit(limiter, '/api/answer', 'ip')
    expect(res?.status).toBe(429)
    expect(await res?.json()).toEqual({
      error: 'Rate limit exceeded. Please retry shortly.',
    })
  })

  it('keys the limiter by route:ip', async () => {
    let seen = ''
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        seen = key
        return { success: true }
      },
    }
    await enforceRateLimit(limiter, '/api/propose', '9.9.9.9')
    expect(seen).toBe('/api/propose:9.9.9.9')
  })
})

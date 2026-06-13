import { describe, expect, it } from 'vitest'
import { jsonError, statusFor } from './errors'

describe('statusFor', () => {
  it('maps each kind to its HTTP status', () => {
    expect(statusFor('validation')).toBe(400)
    expect(statusFor('not_found')).toBe(404)
    expect(statusFor('conflict')).toBe(409)
    expect(statusFor('unprocessable')).toBe(422)
    expect(statusFor('rate_limited')).toBe(429)
    expect(statusFor('internal')).toBe(500)
  })
})

describe('jsonError', () => {
  it('builds a Response with the mapped status and { error } body', async () => {
    const res = jsonError('not_found', 'Unknown register row.')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Unknown register row.' })
  })
})

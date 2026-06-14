import { describe, expect, it } from 'vitest'
import { classifyApiError, jsonError, statusFor } from './errors'

describe('statusFor', () => {
  it('maps each kind to its HTTP status', () => {
    expect(statusFor('validation')).toBe(400)
    expect(statusFor('not_found')).toBe(404)
    expect(statusFor('conflict')).toBe(409)
    expect(statusFor('unprocessable')).toBe(422)
    expect(statusFor('rate_limited')).toBe(429)
    expect(statusFor('internal')).toBe(500)
  })

  it("maps 'unavailable' to 503", () => {
    expect(statusFor('unavailable')).toBe(503)
  })
})

describe('jsonError', () => {
  it('builds a Response with the mapped status and { error } body', async () => {
    const res = jsonError('not_found', 'Unknown register row.')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Unknown register row.' })
  })
})

describe('classifyApiError', () => {
  const FALLBACK = 'Something went wrong.'

  it('classifies a connection-timeout error as unavailable', () => {
    const result = classifyApiError(
      new Error('timeout exceeded when trying to connect'),
      FALLBACK,
    )
    expect(result.kind).toBe('unavailable')
    expect(result.message).not.toBe(FALLBACK)
    expect(result.message.length).toBeGreaterThan(0)
    expect(result.message).toMatch(/again/i)
  })

  it('classifies Hyperdrive origin timeout as unavailable', () => {
    const result = classifyApiError(
      new Error(
        'Timed out while waiting for a message from the origin database.',
      ),
      FALLBACK,
    )
    expect(result.kind).toBe('unavailable')
    expect(result.message).not.toBe(FALLBACK)
    expect(result.message).toMatch(/again/i)
  })

  it('classifies statement-timeout error as unavailable', () => {
    const result = classifyApiError(
      new Error('canceling statement due to statement timeout'),
      FALLBACK,
    )
    expect(result.kind).toBe('unavailable')
    expect(result.message).not.toBe(FALLBACK)
    expect(result.message).toMatch(/again/i)
  })

  it('classifies Connection terminated error as unavailable', () => {
    const result = classifyApiError(
      new Error('Connection terminated unexpectedly'),
      FALLBACK,
    )
    expect(result.kind).toBe('unavailable')
    expect(result.message).not.toBe(FALLBACK)
    expect(result.message).toMatch(/again/i)
  })

  it('classifies unseeded-register error as internal with config hint', () => {
    const result = classifyApiError(
      new Error(
        'register "acme-first-party-claims-sop" is not seeded — run ...',
      ),
      FALLBACK,
    )
    expect(result.kind).toBe('internal')
    expect(result.message).toMatch(/configured/i)
    expect(result.message).not.toBe(FALLBACK)
  })

  it('uses the fallback message for unknown errors', () => {
    const result = classifyApiError(new Error('boom'), FALLBACK)
    expect(result.kind).toBe('internal')
    expect(result.message).toBe(FALLBACK)
  })

  it('uses the fallback message for non-Error values', () => {
    const result = classifyApiError('weird', FALLBACK)
    expect(result.kind).toBe('internal')
    expect(result.message).toBe(FALLBACK)
  })
})

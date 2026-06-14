import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Pool } from 'pg'
import {
  CONNECT_TIMEOUT_MS,
  LOCAL_DEV_DATABASE_URL,
  STATEMENT_TIMEOUT_MS,
  createPool,
  isConnectionTimeout,
  nodeConnectionString,
  queryWithRetry,
} from './client'

// ── isConnectionTimeout ──────────────────────────────────────────────────────

describe('isConnectionTimeout', () => {
  it('returns true for a connection-timeout error', () => {
    expect(
      isConnectionTimeout(new Error('timeout exceeded when trying to connect')),
    ).toBe(true)
  })

  it('returns false for a statement-timeout error', () => {
    expect(
      isConnectionTimeout(
        new Error('canceling statement due to statement timeout'),
      ),
    ).toBe(false)
  })

  it('returns false for an arbitrary error', () => {
    expect(isConnectionTimeout(new Error('boom'))).toBe(false)
  })

  it('returns false for a non-Error value', () => {
    expect(isConnectionTimeout('x')).toBe(false)
  })
})

// ── queryWithRetry ───────────────────────────────────────────────────────────

describe('queryWithRetry', () => {
  it('calls pool.query once and returns the result on first success', async () => {
    const result = { rows: [{ b: 2 }] }
    const pool = {
      query: vi.fn().mockResolvedValueOnce(result),
    } as unknown as Pool

    const out = await queryWithRetry(pool, 'SELECT 1', [])
    expect(pool.query).toHaveBeenCalledTimes(1)
    expect(out).toBe(result)
  })

  it('retries once on a connection-timeout then returns the second result', async () => {
    const result = { rows: [{ a: 1 }] }
    const pool = {
      query: vi
        .fn()
        .mockRejectedValueOnce(
          new Error('timeout exceeded when trying to connect'),
        )
        .mockResolvedValueOnce(result),
    } as unknown as Pool

    const out = await queryWithRetry(pool, 'SELECT 1', [])
    expect(pool.query).toHaveBeenCalledTimes(2)
    expect(out).toBe(result)
  })

  it('does NOT retry on a statement-timeout error', async () => {
    const pool = {
      query: vi
        .fn()
        .mockRejectedValueOnce(
          new Error('canceling statement due to statement timeout'),
        ),
    } as unknown as Pool

    await expect(queryWithRetry(pool, 'SELECT 1', [])).rejects.toThrow(
      'canceling statement due to statement timeout',
    )
    expect(pool.query).toHaveBeenCalledTimes(1)
  })

  it('does NOT retry on an arbitrary non-connection error', async () => {
    const pool = {
      query: vi.fn().mockRejectedValueOnce(new Error('boom')),
    } as unknown as Pool

    await expect(queryWithRetry(pool, 'SELECT 1', [])).rejects.toThrow('boom')
    expect(pool.query).toHaveBeenCalledTimes(1)
  })

  it('propagates the error if both attempts fail with a connection-timeout', async () => {
    const connErr = new Error('timeout exceeded when trying to connect')
    const pool = {
      query: vi.fn().mockRejectedValue(connErr),
    } as unknown as Pool

    await expect(queryWithRetry(pool, 'SELECT 1', [])).rejects.toThrow(
      'timeout exceeded when trying to connect',
    )
    expect(pool.query).toHaveBeenCalledTimes(2)
  })
})

// ── createPool ───────────────────────────────────────────────────────────────

describe('createPool', () => {
  const saved = process.env.DATABASE_URL
  beforeEach(() => {
    delete process.env.DATABASE_URL
  })
  afterEach(async () => {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  })

  it('throws a clear error when no connection string is available', () => {
    expect(() => createPool()).toThrow(/DATABASE_URL/)
  })

  it('accepts an explicit connection string', async () => {
    const pool = createPool('postgres://u:p@localhost:5432/db')
    expect(pool).toBeDefined()
    await pool.end()
  })

  it('returns a Pool with CONNECT_TIMEOUT_MS and STATEMENT_TIMEOUT_MS options', async () => {
    const pool = createPool('postgres://x')
    expect(pool.options.connectionTimeoutMillis).toBe(CONNECT_TIMEOUT_MS)
    expect(
      (pool.options as unknown as Record<string, unknown>).statement_timeout,
    ).toBe(STATEMENT_TIMEOUT_MS)
    await pool.end()
  })
})

// ── nodeConnectionString ─────────────────────────────────────────────────────

describe('nodeConnectionString', () => {
  const saved = process.env.DATABASE_URL
  afterEach(() => {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  })

  it('falls back to the local dev container when DATABASE_URL is unset', () => {
    delete process.env.DATABASE_URL
    expect(nodeConnectionString()).toBe(LOCAL_DEV_DATABASE_URL)
  })

  it('prefers DATABASE_URL when set', () => {
    process.env.DATABASE_URL = 'postgres://u:p@host:5432/db'
    expect(nodeConnectionString()).toBe('postgres://u:p@host:5432/db')
  })
})

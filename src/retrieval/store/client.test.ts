import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPool,
  LOCAL_DEV_DATABASE_URL,
  nodeConnectionString,
} from './client'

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
})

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

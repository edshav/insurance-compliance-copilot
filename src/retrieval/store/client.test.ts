import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPool } from './client'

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

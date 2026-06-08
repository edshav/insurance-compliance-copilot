import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import { migrate } from './migrate'

describe('migrate (integration)', () => {
  let db: TestDb
  beforeAll(async () => {
    db = await startTestDb()
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('creates the chunks and embeddings tables', async () => {
    const { rows } = await db.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' ORDER BY table_name`,
    )
    const names = rows.map((r) => r.table_name)
    expect(names).toContain('chunks')
    expect(names).toContain('embeddings')
  })

  it('enables the vector extension', async () => {
    const { rows } = await db.pool.query(
      `SELECT 1 FROM pg_extension WHERE extname = 'vector'`,
    )
    expect(rows).toHaveLength(1)
  })

  it('is idempotent: a second run applies nothing', async () => {
    const applied = await migrate(db.pool)
    expect(applied).toEqual([])
  })
})

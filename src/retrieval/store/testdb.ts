import { PostgreSqlContainer } from '@testcontainers/postgresql'
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { Pool } from 'pg'
import { migrate } from './migrate'

export type TestDb = { pool: Pool; stop: () => Promise<void> }

/** Start a throwaway pgvector Postgres, run migrations, return a pool. */
export async function startTestDb(): Promise<TestDb> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'pgvector/pgvector:pg17',
  ).start()
  const pool = new Pool({ connectionString: container.getConnectionUri() })
  await migrate(pool)
  return {
    pool,
    stop: async () => {
      await pool.end()
      await container.stop()
    },
  }
}

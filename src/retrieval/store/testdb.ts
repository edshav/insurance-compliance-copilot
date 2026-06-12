import { PostgreSqlContainer } from '@testcontainers/postgresql'
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { Pool } from 'pg'
import { migrate } from './migrate'

export type TestDb = {
  pool: Pool
  connectionString: string
  stop: () => Promise<void>
}

/** Start a throwaway pgvector Postgres, run migrations, return a pool. */
export async function startTestDb(): Promise<TestDb> {
  // Digest-pinned for reproducibility/supply-chain safety: `pg17` is a mutable
  // tag the upstream rebuilds. The digest is the multi-arch OCI image index, so
  // it stays portable across CI (amd64) and local Colima on Apple Silicon
  // (arm64). Bump tag + digest together; resolve a new one with:
  //   docker buildx imagetools inspect pgvector/pgvector:pg17
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'pgvector/pgvector:pg17@sha256:feb68f4f15446397d8cac7f4fe48fe4586de83160d1fc48b46283312d1a33966',
  ).start()
  const connectionString = container.getConnectionUri()
  const pool = new Pool({ connectionString })
  await migrate(pool)
  return {
    pool,
    connectionString,
    stop: async () => {
      await pool.end()
      await container.stop()
    },
  }
}

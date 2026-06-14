import { Pool } from 'pg'
import type { QueryResult, QueryResultRow } from 'pg'

/**
 * Maximum milliseconds to wait when establishing a new connection to the DB
 * (via Hyperdrive in the Worker). Keeps a cold or contended origin from
 * hanging the request indefinitely — fail fast, surface the error, let the
 * retry helper recover. Tunable via the CONNECT_TIMEOUT_MS export.
 */
export const CONNECT_TIMEOUT_MS = 6_000

/**
 * Maximum milliseconds a single SQL statement may run before Postgres cancels
 * it. Bounds runaway queries without touching the connection-level timeout.
 * Deliberately NOT used as the connection-timeout discriminator — a slow query
 * is genuinely slow; retrying it doubles the work. Only a failed *connect* is
 * safe to retry. Tunable via the STATEMENT_TIMEOUT_MS export.
 */
export const STATEMENT_TIMEOUT_MS = 15_000

/**
 * One pool, two connection sources: an explicit string (the Worker passes
 * env.HYPERDRIVE.connectionString in Phase B) or DATABASE_URL in Node.
 */
export function createPool(connectionString?: string): Pool {
  const cs = connectionString ?? process.env.DATABASE_URL
  if (!cs) {
    throw new Error(
      'No connection string: pass one to createPool() or set DATABASE_URL.',
    )
  }
  return new Pool({
    connectionString: cs,
    connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
    statement_timeout: STATEMENT_TIMEOUT_MS,
  })
}

/**
 * Returns true only when `err` is a connection-establishment timeout — i.e. the
 * pool could not acquire a connection at all. Deliberately excludes statement
 * timeouts (`canceling statement due to statement timeout`): a slow query is
 * genuinely slow; retrying it doubles the work. Only a failed *connect* is safe
 * to retry.
 */
export function isConnectionTimeout(err: unknown): boolean {
  return (
    err instanceof Error &&
    /timeout exceeded when trying to connect/i.test(err.message)
  )
}

/**
 * Run a read query through `pool.query`, retrying once if the first attempt
 * fails with a connection-establishment timeout. Safe because every caller is a
 * SELECT — idempotent reads only, so a retry can never double a write. One retry
 * is the right ceiling: a cold Hyperdrive origin connection usually succeeds on
 * the second attempt once the pool has warmed.
 */
export async function queryWithRetry<R extends QueryResultRow>(
  pool: Pool,
  text: string,
  params?: unknown[],
): Promise<QueryResult<R>> {
  try {
    return await pool.query<R>(text, params as never)
  } catch (err) {
    if (!isConnectionTimeout(err)) throw err
    return await pool.query<R>(text, params as never)
  }
}

/**
 * The standing local dev Postgres (`icc-hitl-pg`, brought up by `pnpm run
 * db:up`). Loopback bind + trust auth, so this is a convenience default for the
 * offline CLIs — not a secret. See docs/local-dev.md.
 */
export const LOCAL_DEV_DATABASE_URL =
  'postgres://postgres:postgres@127.0.0.1:5544/postgres'

/** DATABASE_URL when set, else the local dev container. */
export function nodeConnectionString(): string {
  return process.env.DATABASE_URL ?? LOCAL_DEV_DATABASE_URL
}

/**
 * Pool for the offline Node CLIs (db:migrate, index:corpus, seed:register,
 * retrieve:query, answer:query): defaults to the local dev container so the
 * everyday local path needs no `export DATABASE_URL`, while a Supabase/real run
 * stays an explicit opt-in via DATABASE_URL. Worker code uses createPool().
 */
export function nodePool(): Pool {
  return createPool(nodeConnectionString())
}

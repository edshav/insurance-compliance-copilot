import { Pool } from 'pg'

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
  return new Pool({ connectionString: cs })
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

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

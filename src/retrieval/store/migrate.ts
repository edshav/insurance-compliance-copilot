import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Pool } from 'pg'
import { createPool } from './client'

/** Apply unapplied `.sql` files in filename order; returns the names applied. */
export async function migrate(pool: Pool): Promise<string[]> {
  // Computed lazily, not at module eval: this is Node-only (filesystem +
  // import.meta.url) and the barrel that re-exports migrate() is also imported
  // by the Worker, where import.meta.url is undefined and would crash on import.
  const migrationsDir = join(
    dirname(fileURLToPath(import.meta.url)),
    'migrations',
  )
  await pool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  )
  const done = new Set(
    (
      await pool.query<{ name: string }>('SELECT name FROM schema_migrations')
    ).rows.map((r) => r.name),
  )
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  const applied: string[] = []
  for (const file of files) {
    if (done.has(file)) continue
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
        file,
      ])
      await client.query('COMMIT')
      applied.push(file)
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {})
      throw err
    } finally {
      client.release()
    }
  }
  return applied
}

// CLI entry: `pnpm run db:migrate`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pool = createPool()
  try {
    const applied = await migrate(pool)
    console.log(
      applied.length
        ? `applied: ${applied.join(', ')}`
        : 'no pending migrations',
    )
  } finally {
    await pool.end()
  }
}

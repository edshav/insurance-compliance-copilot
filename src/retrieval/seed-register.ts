// src/retrieval/seed-register.ts
// CLI entry: `pnpm run seed:register` — load the bundled, schema-validated
// register fixture into Postgres. Idempotent: ON CONFLICT DO NOTHING, so a
// re-seed never duplicates rows or clobbers a human-accepted edit.
import { pathToFileURL } from 'node:url'
import { acmeRegister } from '#/artifact'
import { createPool } from './store/client'
import { seedRegister } from './store/register-store'

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pool = createPool()
  try {
    await seedRegister(pool, acmeRegister)
    const { rows } = await pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM register_rows WHERE artifact_id = $1',
      [acmeRegister.artifactId],
    )
    console.log(
      `register "${acmeRegister.artifactId}" seeded (${rows[0].n} rows present)`,
    )
  } finally {
    await pool.end()
  }
}

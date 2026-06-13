import { createPool, loadAuditTrail } from '#/retrieval'
import type { AuditRecord } from '#/artifact'
import type { ServiceEnv } from './env'

/** The per-row decision history, newest first. An unknown row is an empty trail. */
export async function readAudit(
  cfg: ServiceEnv,
  target: { artifactId: string; rowId: string },
): Promise<AuditRecord[]> {
  const pool = createPool(cfg.connectionString)
  try {
    return await loadAuditTrail(pool, target.artifactId, target.rowId)
  } finally {
    await pool.end()
  }
}

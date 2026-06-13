import { createPool, loadRegister } from '#/retrieval'
import type { ComplianceRegister } from '#/artifact'
import type { ServiceEnv } from './env'

export type RegisterOutcome =
  | { ok: true; register: ComplianceRegister }
  | { ok: false; code: 'not_found'; message: string }

export async function readRegister(
  cfg: ServiceEnv,
  artifactId: string,
): Promise<RegisterOutcome> {
  const pool = createPool(cfg.connectionString)
  try {
    const register = await loadRegister(pool, artifactId)
    if (register === null) {
      return {
        ok: false,
        code: 'not_found',
        message: `Register "${artifactId}" is not seeded — run \`pnpm run seed:register\`.`,
      }
    }
    return { ok: true, register }
  } finally {
    await pool.end()
  }
}

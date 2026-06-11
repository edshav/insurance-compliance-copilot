// src/artifact/seed.ts
import raw from './fixtures/acme-first-party-sop.json'
import { complianceRegisterSchema } from './register-schema'
import type { ComplianceRegister } from './register-schema'

/** The committed demo register, schema-validated at module init so a bad edit
 *  fails loudly everywhere it is imported (Worker route included) — never a
 *  best-effort partial register. */
export const acmeRegister: ComplianceRegister =
  complianceRegisterSchema.parse(raw)

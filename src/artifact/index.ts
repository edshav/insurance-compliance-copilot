// Public surface for the artifact domain (#/artifact).
export {
  conformanceStatusSchema,
  registerRowSchema,
  complianceRegisterSchema,
} from './register-schema'
export type {
  ConformanceStatus,
  RegisterRow,
  ComplianceRegister,
} from './register-schema'
export { acmeRegister } from './seed'
export { clauseDiffSchema } from './diff'
export type { ClauseDiff } from './diff'
export { auditRecordSchema } from './audit'
export type { AuditRecord } from './audit'

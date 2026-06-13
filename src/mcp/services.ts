import type { ProposeOutcome, RegisterOutcome } from '#/server'
import type { AnswerResult } from '#/workbench'
import type { AuditRecord } from '#/artifact'

/** The capabilities the MCP tools call. Injected into buildMcpServer so the
 *  protocol layer is testable with fakes (no env / pg / HTTP). */
export type McpServices = {
  ask(question: string): Promise<AnswerResult>
  register(artifactId: string): Promise<RegisterOutcome>
  propose(t: { artifactId: string; rowId: string }): Promise<ProposeOutcome>
  audit(t: { artifactId: string; rowId: string }): Promise<AuditRecord[]>
}

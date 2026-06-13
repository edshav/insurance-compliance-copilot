import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker'
import { z } from 'zod'
import { acmeRegister } from '#/artifact'
import type { McpServices } from './services'
import {
  summarizeAnswer,
  summarizeAudit,
  summarizeProposal,
  summarizeRegister,
} from './summarize'

/** Build the MCP server: four read + propose tools over the injected services.
 *  No write tool — the accept/reject is a human action in the workbench (D6).
 *  CfWorkerJsonSchemaValidator runs in Node (tests) AND workerd (route) without
 *  eval, so the same wiring is portable. */
export function buildMcpServer(services: McpServices): McpServer {
  const server = new McpServer(
    { name: 'insurance-compliance-copilot', version: '0.1.0' },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  )

  server.registerTool(
    'ask_compliance_question',
    {
      title: 'Ask a compliance question',
      description:
        'Answer a California claims-handling compliance question, grounded in cited statute/regulation passages (Cal. Ins. Code §790.03, 10 CCR §2695). Returns the cited answer, the evidence passages, and which compliance-register clauses the cited law touches — or a refusal when retrieval does not support an answer.',
      inputSchema: { question: z.string().min(1).max(500) },
    },
    async ({ question }) => {
      const result = await services.ask(question)
      return {
        content: [{ type: 'text', text: summarizeAnswer(result) }],
        structuredContent: result,
      }
    },
  )

  server.registerTool(
    'get_compliance_register',
    {
      title: 'Get the compliance register',
      description:
        'List the compliance-register rows (SOP clauses) with their conformance status and controlling citations. Rows with status "conflict" are the candidates for propose_clause_fix. Omit artifactId to read the seeded demo register.',
      inputSchema: { artifactId: z.string().optional() },
    },
    async ({ artifactId }) => {
      const outcome = await services.register(
        artifactId ?? acmeRegister.artifactId,
      )
      if (!outcome.ok) {
        return {
          content: [{ type: 'text', text: outcome.message }],
          isError: true,
        }
      }
      return {
        content: [{ type: 'text', text: summarizeRegister(outcome.register) }],
        structuredContent: outcome.register,
      }
    },
  )

  server.registerTool(
    'propose_clause_fix',
    {
      title: 'Propose a fix for a conflicted clause',
      description:
        'For a register row in conflict, draft a minimal revision of the SOP clause to conform to its controlling law (fetched by citation from the indexed corpus — server-grounded). Returns the proposed before/after diff, rationale, and grounding passages. Writes nothing: a human accepts or rejects the diff in the workbench.',
      inputSchema: { artifactId: z.string().min(1), rowId: z.string().min(1) },
    },
    async ({ artifactId, rowId }) => {
      const outcome = await services.propose({ artifactId, rowId })
      if (!outcome.ok) {
        return {
          content: [{ type: 'text', text: outcome.message }],
          isError: true,
        }
      }
      return {
        content: [{ type: 'text', text: summarizeProposal(outcome.result) }],
        structuredContent: outcome.result,
      }
    },
  )

  server.registerTool(
    'get_audit_trail',
    {
      title: 'Get a clause decision history',
      description:
        'Return the append-only decision history (accept/reject of proposed fixes) for one register row, newest first.',
      inputSchema: { artifactId: z.string().min(1), rowId: z.string().min(1) },
    },
    async ({ artifactId, rowId }) => {
      const records = await services.audit({ artifactId, rowId })
      return {
        content: [{ type: 'text', text: summarizeAudit(records) }],
        structuredContent: { records },
      }
    },
  )

  return server
}

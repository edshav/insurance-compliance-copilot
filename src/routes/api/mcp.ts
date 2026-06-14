import { createFileRoute } from '@tanstack/react-router'

// MCP Streamable-HTTP endpoint (stateless, fetch-native). Read + propose tools
// only — no write tool; the accept/reject stays a human action in the workbench
// (D6). Worker-only deps (cloudflare:workers, #/server (pg), #/mcp, the SDK) are
// dynamically imported inside the handler — the /api/answer discipline.

export const Route = createFileRoute('/api/mcp')({
  server: { handlers: { POST: handle, GET: handle, DELETE: handle } },
})

async function handle({ request }: { request: Request }): Promise<Response> {
  const { env } = await import('cloudflare:workers')

  // Endpoint-scoped rate limit — not per-tool (per-tool budgets deferred, §4).
  const {
    enforceRateLimit,
    serviceEnv,
    runAnswer,
    proposeForRow,
    readRegister,
    readAudit,
  } = await import('#/server')
  const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const limited = await enforceRateLimit(env.AI_RATE_LIMITER, '/api/mcp', ip)
  if (limited) return limited

  const { buildMcpServer } = await import('#/mcp')
  const { WebStandardStreamableHTTPServerTransport } =
    await import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js')

  const cfg = serviceEnv(env)
  const server = buildMcpServer({
    ask: (question) => runAnswer(cfg, question),
    register: (artifactId) => readRegister(cfg, artifactId),
    propose: (target) => proposeForRow(cfg, target),
    audit: (target) => readAudit(cfg, target),
  })
  const transport = new WebStandardStreamableHTTPServerTransport() // stateless
  await server.connect(transport)
  return transport.handleRequest(request)
}

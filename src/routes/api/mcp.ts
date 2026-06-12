import { createFileRoute } from '@tanstack/react-router'

// MCP Streamable-HTTP endpoint (stateless, fetch-native). Worker-only deps
// (the SDK) are dynamically imported inside the handler — the /api/answer
// discipline (no top-level eval of worker-only modules in the route tree).
// SPIKE: a single ping_echo tool to prove the transport + workerd validation.
// Task 5 replaces the inline server with buildMcpServer(real services).

export const Route = createFileRoute('/api/mcp')({
  server: { handlers: { POST: handle, GET: handle, DELETE: handle } },
})

async function handle({ request }: { request: Request }): Promise<Response> {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
  const { WebStandardStreamableHTTPServerTransport } =
    await import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js')
  const { CfWorkerJsonSchemaValidator } =
    await import('@modelcontextprotocol/sdk/validation/cfworker')
  const { z } = await import('zod')

  const server = new McpServer(
    { name: 'insurance-compliance-copilot', version: '0.1.0' },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  )
  server.registerTool(
    'ping_echo',
    {
      title: 'Echo',
      description: 'Echo the message back (transport smoke).',
      inputSchema: { msg: z.string() },
    },
    async ({ msg }) => ({ content: [{ type: 'text', text: `echo: ${msg}` }] }),
  )

  const transport = new WebStandardStreamableHTTPServerTransport() // stateless
  await server.connect(transport)
  return transport.handleRequest(request)
}

import { createFileRoute } from '@tanstack/react-router'

// The HITL diff's propose step: load the conflicted register row, fetch the
// controlling-law chunks BY CITATION from the indexed corpus (server-grounded
// evidence — never client-supplied), run the diff proposer, return the
// assembled DiffCardPayload (or a first-class no_proposal). Worker-only deps
// are dynamically imported inside the handler, the /api/answer pattern.

/** Body must be { artifactId: string, rowId: string } — manual check, no
 *  schema dep in the route tree. */
function readTarget(
  raw: unknown,
): { artifactId: string; rowId: string } | null {
  if (typeof raw !== 'object' || raw === null) return null
  const { artifactId, rowId } = raw as {
    artifactId?: unknown
    rowId?: unknown
  }
  if (typeof artifactId !== 'string' || artifactId.trim().length === 0)
    return null
  if (typeof rowId !== 'string' || rowId.trim().length === 0) return null
  return { artifactId: artifactId.trim(), rowId: rowId.trim() }
}

export const Route = createFileRoute('/api/propose')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return Response.json(
            {
              error:
                'Body must be JSON: { "artifactId": "...", "rowId": "..." }',
            },
            { status: 400 },
          )
        }
        const target = readTarget(raw)
        if (target === null) {
          return Response.json(
            { error: 'Pass non-empty artifactId and rowId strings.' },
            { status: 400 },
          )
        }

        try {
          const { env } = await import('cloudflare:workers')
          const { serviceEnv, proposeForRow } = await import('#/server')
          const { toDiffCard } = await import('#/workbench')
          const outcome = await proposeForRow(serviceEnv(env), target)
          if (!outcome.ok) {
            const status = outcome.code === 'not_found' ? 404 : 422
            return Response.json({ error: outcome.message }, { status })
          }
          return Response.json(toDiffCard(outcome.result))
        } catch (err) {
          // Product surface: log the real error for `wrangler tail`, return a
          // safe generic message — no stack traces, adapter URLs, or creds.
          console.error('POST /api/propose failed:', err)
          return Response.json(
            { error: 'Proposing a fix failed. Please try again.' },
            { status: 500 },
          )
        }
      },
    },
  },
})

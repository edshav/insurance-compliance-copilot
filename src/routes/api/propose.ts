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

        const { runApiRoute, serviceEnv, proposeForRow, jsonError } =
          await import('#/server')
        const { toDiffCard } = await import('#/workbench')
        return runApiRoute({
          route: '/api/propose',
          request,
          failureMessage: 'Proposing a fix failed. Please try again.',
          limiter: (env) => env.AI_RATE_LIMITER,
          work: async (env) => {
            const outcome = await proposeForRow(serviceEnv(env), target)
            if (!outcome.ok) {
              return jsonError(
                outcome.code === 'not_found' ? 'not_found' : 'unprocessable',
                outcome.message,
              )
            }
            return Response.json(toDiffCard(outcome.result))
          },
        })
      },
    },
  },
})

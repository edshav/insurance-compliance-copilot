import { createFileRoute } from '@tanstack/react-router'

// The per-row audit trail (D6, slice 6 read side): newest-first decision history
// for one register row. Worker-only deps are dynamically imported inside the
// handler (the /api/answer pattern). An unknown row is an empty trail, not a
// 404 — "no decisions yet" is a valid state.

/** Query must carry non-empty artifactId + rowId — manual check, no schema dep
 *  in the route tree (the /api/propose readTarget pattern). */
function readTarget(url: URL): { artifactId: string; rowId: string } | null {
  const artifactId = url.searchParams.get('artifactId')?.trim()
  const rowId = url.searchParams.get('rowId')?.trim()
  if (!artifactId || !rowId) return null
  return { artifactId, rowId }
}

export const Route = createFileRoute('/api/audit')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const target = readTarget(new URL(request.url))
        if (target === null) {
          return Response.json(
            { error: 'Pass non-empty artifactId and rowId query params.' },
            { status: 400 },
          )
        }
        const { runApiRoute, serviceEnv, readAudit } = await import('#/server')
        return runApiRoute({
          route: '/api/audit',
          request,
          failureMessage: 'Loading the audit trail failed. Please try again.',
          limiter: (env) => env.API_RATE_LIMITER,
          work: async (env) =>
            Response.json({
              records: await readAudit(serviceEnv(env), target),
            }),
        })
      },
    },
  },
})

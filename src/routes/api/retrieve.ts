import { createFileRoute } from '@tanstack/react-router'

// Phase B verification probe (M1, D10/D11). Proves the in-Worker path end to end:
// query embedding via the env.AI binding → pg over Hyperdrive → denseSearch. NOT a
// product surface (no citations/answer/refuse guard — later slices); it confirms
// pg + nodejs_compat + Hyperdrive + env.AI from the Worker runtime. GET /api/retrieve?q=...
//
// Worker-only deps (cloudflare:workers, pg via #/retrieval) are loaded with dynamic
// import() INSIDE the handler, not at module top-level: a top-level import that fails to
// evaluate in the bundled worker would kill the route before any try/catch could see it.
const EMBEDDER_ID = '@cf/baai/bge-m3'

export const Route = createFileRoute('/api/retrieve')({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const q = new URL(request.url).searchParams.get('q')?.trim()
        if (!q) {
          return Response.json({ error: 'pass ?q=<question>' }, { status: 400 })
        }

        const { runApiRoute, serviceEnv } = await import('#/server')
        const { createPool, denseSearch } = await import('#/retrieval')
        return runApiRoute({
          route: '/api/retrieve',
          request,
          failureMessage: 'Retrieval failed. Please try again.',
          limiter: (env) => env.API_RATE_LIMITER,
          work: async (env) => {
            const cfg = serviceEnv(env)

            // In-Worker query embedding (binding, not the REST embedder used to index).
            const out = await cfg.ai.run(EMBEDDER_ID, { text: [q] })
            const queryVec = (out as { data?: number[][] }).data?.[0]
            if (!queryVec) {
              return Response.json(
                { error: 'AI binding returned no embedding' },
                { status: 502 },
              )
            }

            // Read the pgvector store over Hyperdrive; one pool per request.
            const pool = createPool(cfg.connectionString)
            try {
              const hits = await denseSearch(pool, queryVec, 5, EMBEDDER_ID)
              return Response.json({
                query: q,
                count: hits.length,
                hits: hits.map((h) => ({
                  rank: h.rank,
                  score: Number(h.score.toFixed(4)),
                  citation: h.chunk.citation,
                  heading: h.chunk.heading,
                  snippet: h.chunk.body.slice(0, 200),
                })),
              })
            } finally {
              await pool.end()
            }
          },
        })
      },
    },
  },
})

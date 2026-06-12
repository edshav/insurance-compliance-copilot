import { createFileRoute } from '@tanstack/react-router'
import type { AiRunner } from '#/retrieval'
import type { CardPassage } from '#/workbench'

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
          const { chunksByCitation, createPool, loadRow } =
            await import('#/retrieval')
          const { assembleDiffPayload, BindingDiffProposer, FakeDiffProposer } =
            await import('#/workbench')

          const ai = env.AI as unknown as AiRunner
          const fake = (env.FAKE_AI as string) === '1'
          const proposer = fake
            ? new FakeDiffProposer()
            : new BindingDiffProposer(ai)

          const pool = createPool(env.HYPERDRIVE.connectionString)
          try {
            const row = await loadRow(pool, target.artifactId, target.rowId)
            if (row === null) {
              return Response.json(
                { error: 'Unknown register row.' },
                { status: 404 },
              )
            }
            if (row.status !== 'conflict') {
              return Response.json(
                {
                  error:
                    'Only a clause in conflict can receive a proposed fix.',
                },
                { status: 422 },
              )
            }
            // Law text per controlling citation; dedupe across citations
            // (a broad and a narrow citation can both pull the same chunk).
            const lists = await Promise.all(
              row.controllingCitations.map((c) => chunksByCitation(pool, c)),
            )
            const seen = new Set<string>()
            const lawPassages: CardPassage[] = []
            for (const chunk of lists.flat()) {
              if (seen.has(chunk.chunkId)) continue
              seen.add(chunk.chunkId)
              lawPassages.push({
                chunkId: chunk.chunkId,
                citation: chunk.citation,
                heading: chunk.heading,
                text: chunk.body,
                sourceUrl: chunk.source.url,
              })
            }
            if (lawPassages.length === 0) {
              return Response.json(
                {
                  error:
                    'The controlling law is not in the index — run `pnpm run index:corpus`.',
                },
                { status: 422 },
              )
            }
            const proposal = await proposer.propose({
              clauseRef: row.clauseRef,
              clauseText: row.clauseText,
              passages: lawPassages,
            })
            return Response.json(
              assembleDiffPayload(
                target.artifactId,
                row,
                proposal,
                lawPassages,
              ),
            )
          } finally {
            await pool.end()
          }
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

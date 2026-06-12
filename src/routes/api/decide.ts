import { createFileRoute } from '@tanstack/react-router'

// The HITL decision (D6 — nothing is written without it), now recorded as an
// append-only audit entry (slice 6). The client round-trips the structured
// ClauseDiff; accept applies it AND writes its audit row in one transaction
// (the optimistic-concurrency token the human reviewed) — a stale proposal or
// double-accept is a 409, never a blind overwrite, and writes no audit row.
// Reject writes nothing to the register but records the decision. The diff is
// zod-validated inside the dynamic import (no schema dep in the route tree).

export const Route = createFileRoute('/api/decide')({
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
                'Body must be JSON: { "decision": "accept"|"reject", "diff": {...} }',
            },
            { status: 400 },
          )
        }
        const decision = (raw as { decision?: unknown } | null)?.decision
        if (decision !== 'accept' && decision !== 'reject') {
          return Response.json(
            { error: 'decision must be "accept" or "reject".' },
            { status: 400 },
          )
        }

        try {
          const { clauseDiffSchema } = await import('#/artifact')
          const parsed = clauseDiffSchema.safeParse(
            (raw as { diff?: unknown }).diff,
          )
          if (!parsed.success) {
            return Response.json(
              { error: 'diff is not a valid clause diff.' },
              { status: 400 },
            )
          }
          const diff = parsed.data

          // Enforce the one sanctioned transition (conflict → conforms) for
          // both accept and reject: any other before/after pair is a
          // schema-valid diff the propose path can never produce.
          if (
            diff.before.status !== 'conflict' ||
            diff.after.status !== 'conforms'
          ) {
            return Response.json(
              {
                error:
                  'A proposed fix can only move a conflict row to conforms.',
              },
              { status: 422 },
            )
          }

          const { env } = await import('cloudflare:workers')
          const { createPool, recordDecision } = await import('#/retrieval')
          const pool = createPool(env.HYPERDRIVE.connectionString)
          try {
            const result = await recordDecision(pool, { decision, diff })
            if (result.outcome === 'missing') {
              return Response.json(
                { error: 'Unknown register row.' },
                { status: 404 },
              )
            }
            if (result.outcome === 'stale') {
              return Response.json(
                {
                  error:
                    'The clause changed since this proposal was drafted — nothing was written. Propose a fresh fix.',
                },
                { status: 409 },
              )
            }
            if (result.outcome === 'recorded') {
              return Response.json({
                decision: 'reject',
                applied: false,
                audit: result.audit,
              })
            }
            return Response.json({
              decision: 'accept',
              applied: true,
              row: {
                rowId: result.row.id,
                clauseRef: result.row.clauseRef,
                clauseText: result.row.clauseText,
                status: result.row.status,
              },
              audit: result.audit,
            })
          } finally {
            await pool.end()
          }
        } catch (err) {
          console.error('POST /api/decide failed:', err)
          return Response.json(
            { error: 'Recording the decision failed. Please try again.' },
            { status: 500 },
          )
        }
      },
    },
  },
})

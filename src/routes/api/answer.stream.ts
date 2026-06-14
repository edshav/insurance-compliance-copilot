import { createFileRoute } from '@tanstack/react-router'

// Streaming sibling of /api/answer (M3, D28): same gate-aware pipeline, but the
// step events are teed to the client over SSE and the verified card arrives as the
// `card` event. Worker-only deps are dynamically imported INSIDE the handler.

const MAX_QUESTION_CHARS = 500

/** Body must be { question: string } — inline check, no schema dep in the route
 *  tree (mirrors api/answer.ts; deliberately duplicated to keep the route bundle
 *  free of the #/server → pg transitive import). */
function readQuestion(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const q = (raw as { question?: unknown }).question
  if (typeof q !== 'string') return null
  const trimmed = q.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_CHARS) return null
  return trimmed
}

export const Route = createFileRoute('/api/answer/stream')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return Response.json(
            { error: 'Body must be JSON: { "question": "..." }' },
            { status: 400 },
          )
        }
        const question = readQuestion(raw)
        if (question === null) {
          return Response.json(
            {
              error: `Pass a non-empty question (max ${MAX_QUESTION_CHARS} chars).`,
            },
            { status: 400 },
          )
        }

        const { runStreamRoute, serviceEnv, runAnswer } =
          await import('#/server')
        return runStreamRoute({
          route: '/api/answer/stream',
          request,
          failureMessage: 'Answering failed. Please try again.',
          limiter: (env) => env.AI_RATE_LIMITER,
          produce: async (env, emit) => {
            const result = await runAnswer(serviceEnv(env), question, emit)
            emit({ type: 'card', result })
          },
        })
      },
    },
  },
})

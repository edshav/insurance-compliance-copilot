import { createFileRoute } from '@tanstack/react-router'

// The M2 product surface (D23): runs the gate-aware M1 pipeline in the Worker
// and returns the assembled AnswerCardPayload. Worker-only deps (cloudflare:workers,
// pg via #/retrieval) are dynamically imported INSIDE the handler — the proven
// /api/retrieve pattern: a top-level import that fails to evaluate in the bundled
// worker would kill the route before any try/catch could see it.

const MAX_QUESTION_CHARS = 500

/** Body must be { question: string } — manual check, no schema dep in the route tree. */
function readQuestion(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const q = (raw as { question?: unknown }).question
  if (typeof q !== 'string') return null
  const trimmed = q.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_CHARS) return null
  return trimmed
}

export const Route = createFileRoute('/api/answer')({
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

        const { runApiRoute, serviceEnv, runAnswer } = await import('#/server')
        return runApiRoute({
          route: '/api/answer',
          request,
          failureMessage: 'Answering failed. Please try again.',
          limiter: (env) => env.AI_RATE_LIMITER,
          work: async (env) =>
            Response.json(await runAnswer(serviceEnv(env), question)),
        })
      },
    },
  },
})

import { createFileRoute } from '@tanstack/react-router'
import type { AiRunner } from '#/retrieval'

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

        try {
          const { env } = await import('cloudflare:workers')
          const {
            answerQuestion,
            BindingEmbedder,
            BindingGenerator,
            BindingLoopReasoner,
            BindingReranker,
            createPool,
            FakeEmbedder,
            FakeGenerator,
            FakeLoopReasoner,
            FakeReranker,
            generateAnswer,
            loadRegister,
            retrieve,
          } = await import('#/retrieval')
          const { assemblePayload } = await import('#/workbench')
          const { acmeRegister } = await import('#/artifact')

          // The generated Ai type's run() is generic over the model catalog;
          // AiRunner is the domain's structural seam over the same function.
          const ai = env.AI as unknown as AiRunner
          // env.FAKE_AI is typed as the literal "" (the deployed default);
          // cast to string so the "1" comparison is valid for .dev.vars overrides.
          const fake = (env.FAKE_AI as string) === '1'
          const embedder = fake ? new FakeEmbedder() : new BindingEmbedder(ai)
          const reranker = fake ? new FakeReranker() : new BindingReranker(ai)
          const generator = fake
            ? new FakeGenerator()
            : new BindingGenerator(ai)
          const reasoner = fake
            ? new FakeLoopReasoner()
            : new BindingLoopReasoner(ai)

          const pool = createPool(env.HYPERDRIVE.connectionString)
          try {
            // Run the register load and the answer pipeline concurrently —
            // the register is only consumed after answerQuestion completes.
            // Unseeded is a setup error, surfaced loudly (never a silent
            // fallback to the seed); the error still surfaces here.
            const [register, result] = await Promise.all([
              loadRegister(pool, acmeRegister.artifactId),
              answerQuestion(question, {
                retrieve: (q) => retrieve(pool, { embedder, reranker }, q),
                generate: (q, hits) => generateAnswer(q, hits, { generator }),
                reasoner,
              }),
            ])
            if (register === null) {
              throw new Error(
                `register "${acmeRegister.artifactId}" is not seeded — run \`pnpm run db:migrate\` then \`pnpm run seed:register\``,
              )
            }
            return Response.json(assemblePayload(question, result, register))
          } finally {
            await pool.end()
          }
        } catch (err) {
          // Product surface: log the real error for `wrangler tail`, return a
          // safe generic message — no stack traces, adapter URLs, or creds.
          console.error('POST /api/answer failed:', err)
          return Response.json(
            { error: 'Answering failed. Please try again.' },
            { status: 500 },
          )
        }
      },
    },
  },
})

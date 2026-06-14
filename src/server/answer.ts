import {
  answerQuestion,
  createPool,
  generateAnswer,
  loadRegister,
  retrieve,
} from '#/retrieval'
import type { StepEmitter } from '#/retrieval'
import { acmeRegister } from '#/artifact'
import { GEN_AI, OP, withSpan } from '#/observability'
import { buildAnswerResult } from '#/workbench'
import type { AnswerResult } from '#/workbench'
import { buildPipelineAdapters } from './adapters'
import type { ServiceEnv } from './env'

/** Run the gate-aware pipeline + register impact → the domain AnswerResult.
 *  Throws on an unseeded register / operational failure (the caller maps it to a
 *  generic 500 / JSON-RPC error, logging the real cause). */
export async function runAnswer(
  cfg: ServiceEnv,
  question: string,
  onStep?: StepEmitter,
): Promise<AnswerResult> {
  return withSpan('invoke_agent', async (span) => {
    span.setAttribute(GEN_AI.OPERATION_NAME, OP.INVOKE_AGENT)
    const { embedder, reranker, generator, reasoner } =
      buildPipelineAdapters(cfg)
    const pool = createPool(cfg.connectionString)
    try {
      const [register, result] = await Promise.all([
        loadRegister(pool, acmeRegister.artifactId),
        answerQuestion(
          question,
          {
            retrieve: (q) => retrieve(pool, { embedder, reranker }, q),
            generate: (q, hits) =>
              generateAnswer(q, hits, { generator }, undefined, onStep),
            reasoner,
          },
          undefined,
          onStep,
        ),
      ])
      if (register === null) {
        throw new Error(
          `register "${acmeRegister.artifactId}" is not seeded — run \`pnpm run db:migrate\` then \`pnpm run seed:register\``,
        )
      }
      const card = buildAnswerResult(question, result, register)
      span.setAttribute('answer.kind', card.kind)
      span.setAttribute('answer.route', result.route.complexity)
      return card
    } finally {
      await pool.end()
    }
  })
}

import {
  answerQuestion,
  createPool,
  generateAnswer,
  loadRegister,
  retrieve,
} from '#/retrieval'
import { acmeRegister } from '#/artifact'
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
): Promise<AnswerResult> {
  const { embedder, reranker, generator, reasoner } = buildPipelineAdapters(cfg)
  const pool = createPool(cfg.connectionString)
  try {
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
    return buildAnswerResult(question, result, register)
  } finally {
    await pool.end()
  }
}

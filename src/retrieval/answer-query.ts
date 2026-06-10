// src/retrieval/answer-query.ts
import { pathToFileURL } from 'node:url'
import { createPool } from './store/client'
import {
  selectEmbedder,
  selectGenerator,
  selectLoopReasoner,
  selectReranker,
} from './providers'
import { retrieve } from './retrieve/retrieve'
import { generateAnswer } from './generate/generate'
import { answerQuestion } from './loop/orchestrate'
import type { RouteDecision } from './loop/router'
import type { GroundedAnswer } from './generate/types'

/** Human-legible rendering of a grounded answer or refusal. */
export function formatAnswer(result: GroundedAnswer): string {
  if (result.kind === 'refused') {
    return `REFUSED [${result.reason}]${result.detail ? `: ${result.detail}` : ''}`
  }
  const cites = result.claims
    .map((c, i) => `  [${i + 1}] ${c.citation} — "${c.quote}"`)
    .join('\n')
  return `${result.answer}\n\nCitations:\n${cites}`
}

/** One-line route summary: which path the gate chose, why, and how many retrieve
 *  rounds ran. */
export function formatRoute(route: RouteDecision, iterations: number): string {
  const signals =
    route.signals.length > 0 ? ` (signals: ${route.signals.join(', ')})` : ''
  return `path=${route.complexity}${signals} iterations=${iterations}`
}

// CLI entry: `pnpm run answer:query "<question>"`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const query = process.argv.slice(2).join(' ').trim()
  if (!query) {
    console.error('usage: pnpm run answer:query "<question>"')
    process.exit(1)
  }
  const pool = createPool()
  try {
    // Inside the try so a creds-missing throw from any selector still runs the
    // finally and ends the pool, instead of leaking the connection.
    const embedder = selectEmbedder()
    const reranker = selectReranker()
    const generator = selectGenerator()
    const reasoner = selectLoopReasoner()
    const result = await answerQuestion(query, {
      retrieve: (q) => retrieve(pool, { embedder, reranker }, q),
      generate: (q, hits) => generateAnswer(q, hits, { generator }),
      reasoner,
    })
    console.log(formatRoute(result.route, result.iterations))
    console.log(formatAnswer(result.answer))
  } finally {
    await pool.end()
  }
}

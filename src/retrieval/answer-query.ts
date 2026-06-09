// src/retrieval/answer-query.ts
import { pathToFileURL } from 'node:url'
import { createPool } from './store/client'
import { selectEmbedder, selectGenerator, selectReranker } from './providers'
import { retrieve } from './retrieve/retrieve'
import { generateAnswer } from './generate/generate'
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
    const hits = await retrieve(
      pool,
      { embedder: selectEmbedder(), reranker: selectReranker() },
      query,
    )
    const answer = await generateAnswer(query, hits, {
      generator: selectGenerator(),
    })
    console.log(formatAnswer(answer))
  } finally {
    await pool.end()
  }
}

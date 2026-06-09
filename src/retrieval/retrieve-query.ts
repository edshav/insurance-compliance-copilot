import { pathToFileURL } from 'node:url'
import { createPool } from './store/client'
import { selectEmbedder, selectReranker } from './providers'
import { retrieve } from './retrieve/retrieve'
import type { FusedHit } from './retrieve/rrf'

/** One-line, human-legible rendering of a retrieved hit. */
export function formatHit(hit: FusedHit): string {
  const truncated = hit.chunk.body.length > 100
  const snippet = hit.chunk.body.slice(0, 100).replace(/\s+/g, ' ').trim()
  return (
    `${hit.rank}. ${hit.chunk.citation}  [${hit.arms.join('+')}]  ` +
    `rrf=${hit.rrfScore.toFixed(4)} rerank=${hit.rerankScore.toFixed(4)}\n   ${snippet}${truncated ? '…' : ''}`
  )
}

// CLI entry: `pnpm run retrieve:query "<question>"`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const query = process.argv.slice(2).join(' ').trim()
  if (!query) {
    console.error('usage: pnpm run retrieve:query "<question>"')
    process.exit(1)
  }
  const pool = createPool()
  try {
    const hits = await retrieve(
      pool,
      { embedder: selectEmbedder(), reranker: selectReranker() },
      query,
    )
    if (hits.length === 0) {
      console.log('no results')
    } else {
      for (const hit of hits) console.log(formatHit(hit))
    }
  } finally {
    await pool.end()
  }
}

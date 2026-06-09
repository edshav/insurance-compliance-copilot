import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Pool } from 'pg'
import { chunkDocumentSchema, chunkManifestSchema } from '#/shared'
import type { Chunk } from '#/shared'
import { createPool } from './store/client'
import { upsertChunks } from './store/chunk-store'
import { selectEmbedder } from './providers'
import type { Embedder } from './embedder/types'

/** Read every committed chunk artifact named in the chunk manifest. */
export function loadChunks(corpusDir: string): Chunk[] {
  const manifest = chunkManifestSchema.parse(
    JSON.parse(
      readFileSync(join(corpusDir, 'chunks', 'manifest.json'), 'utf8'),
    ),
  )
  const chunks: Chunk[] = []
  for (const entry of manifest.sections) {
    const doc = chunkDocumentSchema.parse(
      JSON.parse(
        readFileSync(join(corpusDir, 'chunks', `${entry.file}.json`), 'utf8'),
      ),
    )
    chunks.push(...doc.chunks)
  }
  return chunks
}

/** Embed every chunk and upsert facts + vectors. Returns the count indexed. */
export async function indexCorpus(
  pool: Pool,
  embedder: Embedder,
  chunks: Chunk[],
): Promise<number> {
  const vectors = await embedder.embed(
    chunks.map((c) => c.embeddingInput),
    'document',
  )
  await upsertChunks(pool, chunks, {
    embedder: embedder.id,
    dim: embedder.dim,
    vectors,
  })
  return chunks.length
}

// CLI entry: `pnpm run index:corpus`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pool = createPool()
  try {
    const corpusDir = join(process.cwd(), 'corpus', 'ca')
    const chunks = loadChunks(corpusDir)
    const embedder = selectEmbedder()
    const n = await indexCorpus(pool, embedder, chunks)
    console.log(`indexed ${n} chunks with embedder ${embedder.id}`)
  } finally {
    await pool.end()
  }
}

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Pool } from 'pg'
import { chunkDocumentSchema, chunkManifestSchema } from '#/shared'
import type { Chunk } from '#/shared'
import { nodePool } from './store/client'
import { upsertChunks, upsertEmbeddings } from './store/chunk-store'
import { naiveEmbedderId } from './retrieve/naive'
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

/** Embed the BODY ONLY (no contextual prefix) and upsert just the naive
 *  embedding rows under `${embedder.id}-body`. Requires the normal index to
 *  have run first (chunks rows must exist for the embeddings FK). Returns the
 *  count indexed. */
export async function indexCorpusNaive(
  pool: Pool,
  embedder: Embedder,
  chunks: Chunk[],
): Promise<number> {
  const vectors = await embedder.embed(
    chunks.map((c) => c.text),
    'document',
  )
  await upsertEmbeddings(
    pool,
    chunks.map((c) => c.id),
    {
      embedder: naiveEmbedderId(embedder.id),
      dim: embedder.dim,
      vectors,
    },
  )
  return chunks.length
}

// CLI entry: `pnpm run index:corpus` (full) / `... --naive` (body-only baseline)
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const naive = process.argv.includes('--naive')
  const pool = nodePool()
  try {
    const corpusDir = join(process.cwd(), 'corpus', 'ca')
    const chunks = loadChunks(corpusDir)
    const embedder = selectEmbedder()
    const n = naive
      ? await indexCorpusNaive(pool, embedder, chunks)
      : await indexCorpus(pool, embedder, chunks)
    const id = naive ? naiveEmbedderId(embedder.id) : embedder.id
    console.log(`indexed ${n} chunks with embedder ${id}`)
  } finally {
    await pool.end()
  }
}

import type { Pool, QueryResultRow } from 'pg'
import type { Chunk, CitationPath } from '#/shared'
import type { EmbeddedVectors, RetrievedChunk, SearchHit } from './types'
import { queryWithRetry } from './client'

const vecToSql = (v: number[]): string => `[${v.join(',')}]`

// Every column is qualified with the `c` alias so the `chunk_id` shared by
// `chunks` and `embeddings` is never ambiguous in the denseSearch join.
const SELECT_COLS = `
  c.chunk_id, c.corpus, c.instrument, c.section, c.subsection_path,
  c.citation, c.heading, c.context_prefix, c.body, c.char_count, c.source
`

type ChunkRow = {
  chunk_id: string
  corpus: string
  instrument: string
  section: string
  subsection_path: string[]
  citation: string
  heading: string | null
  context_prefix: string
  body: string
  char_count: number
  source: RetrievedChunk['source']
}

function rowToChunk(row: ChunkRow): RetrievedChunk {
  return {
    chunkId: row.chunk_id,
    corpus: row.corpus,
    instrument: row.instrument,
    section: row.section,
    subsectionPath: row.subsection_path,
    citation: row.citation,
    heading: row.heading,
    contextPrefix: row.context_prefix,
    body: row.body,
    charCount: row.char_count,
    source: row.source,
  }
}

/** Upsert chunk facts + their vectors in one transaction. Idempotent. */
export async function upsertChunks(
  pool: Pool,
  chunks: Chunk[],
  vectors: EmbeddedVectors,
): Promise<void> {
  if (vectors.vectors.length !== chunks.length) {
    throw new Error(
      `vector count ${vectors.vectors.length} != chunk count ${chunks.length}`,
    )
  }
  const firstVec = vectors.vectors[0]
  if (firstVec && firstVec.length !== vectors.dim) {
    throw new Error(
      `embedded dim ${vectors.dim} != actual vector length ${firstVec.length}`,
    )
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i]
      await client.query(
        `INSERT INTO chunks (chunk_id, corpus, instrument, section, subsection_path,
           citation, heading, context_prefix, body, embedding_input, char_count, source)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (chunk_id) DO UPDATE SET
           corpus = EXCLUDED.corpus, instrument = EXCLUDED.instrument,
           section = EXCLUDED.section, subsection_path = EXCLUDED.subsection_path,
           citation = EXCLUDED.citation, heading = EXCLUDED.heading,
           context_prefix = EXCLUDED.context_prefix, body = EXCLUDED.body,
           embedding_input = EXCLUDED.embedding_input, char_count = EXCLUDED.char_count,
           source = EXCLUDED.source`,
        [
          c.id,
          c.anchor.path.jurisdiction.toLowerCase(),
          c.anchor.path.instrument,
          c.anchor.path.section,
          c.anchor.path.subsectionPath,
          c.anchor.citation,
          c.heading ?? null,
          c.contextPrefix,
          c.text,
          c.embeddingInput,
          c.charCount,
          c.source,
        ],
      )
      await client.query(
        `INSERT INTO embeddings (chunk_id, embedder, dim, vec)
         VALUES ($1,$2,$3,$4::vector)
         ON CONFLICT (chunk_id, embedder) DO UPDATE SET
           dim = EXCLUDED.dim, vec = EXCLUDED.vec, indexed_at = now()`,
        [c.id, vectors.embedder, vectors.dim, vecToSql(vectors.vectors[i])],
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

/** Upsert ONLY embedding rows for already-indexed chunks (the chunks table is
 *  untouched — its FK rows must already exist). Used by the naive baseline to
 *  add a second embedding per chunk under a distinct embedder id. Idempotent. */
export async function upsertEmbeddings(
  pool: Pool,
  chunkIds: string[],
  vectors: EmbeddedVectors,
): Promise<void> {
  if (vectors.vectors.length !== chunkIds.length) {
    throw new Error(
      `vector count ${vectors.vectors.length} != chunk count ${chunkIds.length}`,
    )
  }
  const firstVec = vectors.vectors[0]
  if (firstVec && firstVec.length !== vectors.dim) {
    throw new Error(
      `embedded dim ${vectors.dim} != actual vector length ${firstVec.length}`,
    )
  }
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    for (let i = 0; i < chunkIds.length; i++) {
      await client.query(
        `INSERT INTO embeddings (chunk_id, embedder, dim, vec)
         VALUES ($1,$2,$3,$4::vector)
         ON CONFLICT (chunk_id, embedder) DO UPDATE SET
           dim = EXCLUDED.dim, vec = EXCLUDED.vec, indexed_at = now()`,
        [
          chunkIds[i],
          vectors.embedder,
          vectors.dim,
          vecToSql(vectors.vectors[i]),
        ],
      )
    }
    await client.query('COMMIT')
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    client.release()
  }
}

function toHits<R extends QueryResultRow & ChunkRow>(
  rows: R[],
  score: (row: R) => number,
): SearchHit[] {
  return rows.map((row, i) => ({
    chunk: rowToChunk(row),
    rank: i + 1,
    score: score(row),
  }))
}

/** Nearest chunks to a pre-computed query vector (cosine). */
export async function denseSearch(
  pool: Pool,
  queryVec: number[],
  k: number,
  embedder: string,
): Promise<SearchHit[]> {
  const { rows } = await queryWithRetry<ChunkRow & { distance: number }>(
    pool,
    `SELECT ${SELECT_COLS}, e.vec <=> $1::vector AS distance
       FROM embeddings e JOIN chunks c ON c.chunk_id = e.chunk_id
      WHERE e.embedder = $2
      ORDER BY e.vec <=> $1::vector
      LIMIT $3`,
    [vecToSql(queryVec), embedder, k],
  )
  return toHits(rows, (r) => 1 - Number(r.distance))
}

/** a is a (non-strict) prefix of b. */
const isPrefix = (a: string[], b: string[]): boolean =>
  a.length <= b.length && a.every((seg, i) => seg === b[i])

/** Numeric-aware subsection-path compare so '2' sorts before '10' (Postgres
 *  text[] ordering is lexicographic and would sort '10' < '2'). */
function compareSubsectionPath(a: string[], b: string[]): number {
  const len = Math.min(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const ai = parseInt(a[i], 10)
    const bi = parseInt(b[i], 10)
    const cmp = !isNaN(ai) && !isNaN(bi) ? ai - bi : a[i].localeCompare(b[i])
    if (cmp !== 0) return cmp
  }
  return a.length - b.length
}

/**
 * Exact structured lookup (no retrieval fuzziness): the chunks covering one
 * citation — the cited node's subtree plus its broader parent chunks (the
 * bidirectional prefix rule matchImpact uses). Grounds the HITL diff proposer
 * in the law a register row names. Deterministic order, capped.
 */
export async function chunksByCitation(
  pool: Pool,
  path: CitationPath,
  cap = 6,
): Promise<RetrievedChunk[]> {
  const { rows } = await queryWithRetry<ChunkRow>(
    pool,
    `SELECT ${SELECT_COLS} FROM chunks c
      WHERE c.corpus = $1 AND c.instrument = $2 AND c.section = $3
      ORDER BY c.subsection_path, c.chunk_id`,
    [path.jurisdiction.toLowerCase(), path.instrument, path.section],
  )
  return rows
    .map(rowToChunk)
    .filter(
      (c) =>
        isPrefix(path.subsectionPath, c.subsectionPath) ||
        isPrefix(c.subsectionPath, path.subsectionPath),
    )
    .sort((a, b) => compareSubsectionPath(a.subsectionPath, b.subsectionPath))
    .slice(0, cap)
}

/** Full-text (BM25-style) search over the generated tsvector. */
export async function sparseSearch(
  pool: Pool,
  query: string,
  k: number,
): Promise<SearchHit[]> {
  const { rows } = await queryWithRetry<ChunkRow & { score: number }>(
    pool,
    `SELECT ${SELECT_COLS},
            ts_rank(c.fts, websearch_to_tsquery('english', $1)) AS score
       FROM chunks c
      WHERE c.fts @@ websearch_to_tsquery('english', $1)
      ORDER BY score DESC
      LIMIT $2`,
    [query, k],
  )
  return toHits(rows, (r) => Number(r.score))
}

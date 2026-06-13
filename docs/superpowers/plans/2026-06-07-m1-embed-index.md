# M1 embed + index slice (Phase A) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the committed CA chunk artifacts into a searchable Postgres store — dense vectors (pgvector) + sparse BM25/FTS — with an offline `index:corpus` job and minimal dense/sparse read primitives, all CI-gated against an ephemeral pgvector container.

**Architecture:** A `src/retrieval` domain folder split into two parts. `embedder/` is the _varying_ dependency (an `Embedder` interface with a deterministic `FakeEmbedder` for CI and a real `WorkersAiEmbedder`). `store/` is the _stable, locked_ boundary (D11) that owns **all** Postgres access — connection, migrations, SQL — and exposes only domain-typed functions (`upsertChunks`, `denseSearch`, `sparseSearch`). The store never imports the embedder: `denseSearch` takes a query **vector**, and "embed-then-search" composes above both. An `index-corpus.ts` orchestrator wires them. This is Phase A only; the Supabase/Hyperdrive proof-out (Phase B) is the appendix checklist at the end.

**Tech Stack:** TypeScript (strict, ESM, `verbatimModuleSyntax`) · `pg` (node-postgres) · Postgres + pgvector (HNSW, cosine) + Postgres FTS (`tsvector`/GIN) · Cloudflare Workers AI REST (`@cf/baai/bge-m3`) · Vitest + `@testcontainers/postgresql` · `tsx` CLIs · Zod schemas from `#/shared`.

**Spec:** `docs/superpowers/specs/2026-06-07-m1-embed-index-design.md`

---

## Conventions for every task

- **Imports:** relative within a domain (`./types`), `#/shared` for shared schemas. Use `import type { … }` for type-only imports (`verbatimModuleSyntax` is on).
- **Unused params:** prefix with `_` (e.g. `_mode`) — `noUnusedParameters` is on.
- **Run a single test file:** `pnpm vitest run src/retrieval/<path>.test.ts`.
- **Integration suites need Docker running.** They start a `pgvector/pgvector:pg17` container via Testcontainers; first run pulls the image (slow). Hooks use a 120 s timeout.
- **Commit** at the end of each task with the given message. The Lefthook pre-commit hook runs Prettier + ESLint on staged files automatically.

---

## File structure (created in this plan)

```text
src/retrieval/
  embedder/
    types.ts            # Embedder interface + EmbedMode
    fake.ts             # FakeEmbedder (deterministic; CI)
    fake.test.ts
    workers-ai.ts       # WorkersAiEmbedder + parseEmbeddings (REST)
    workers-ai.test.ts
  store/
    types.ts            # RetrievedChunk, SearchHit, EmbeddedVectors
    client.ts           # createPool(connectionString?)
    client.test.ts
    migrations/
      001_chunks.sql
      002_embeddings.sql
    migrate.ts          # migrate(pool) + CLI main-guard
    migrate.test.ts     # integration (Testcontainers)
    chunk-store.ts      # upsertChunks, denseSearch, sparseSearch, rowToChunk
    chunk-store.test.ts # integration (Testcontainers)
    testdb.ts           # startTestDb() helper (test support; not a .test.ts)
  index-corpus.ts       # loadChunks + indexCorpus + CLI main-guard
  index-corpus.test.ts  # integration (Testcontainers, real corpus, FakeEmbedder)
  index.ts              # public surface (#/retrieval)
```

---

## Task 1: Dependencies, scripts, and the public-surface stub

**Files:**

- Modify: `package.json` (dependencies + scripts)
- Create: `src/retrieval/index.ts`

- [ ] **Step 1: Add the runtime + dev dependencies (exact-pinned, per D9)**

Run:

```bash
pnpm add -E pg
pnpm add -DE @types/pg @testcontainers/postgresql
```

Expected: `package.json` gains `"pg": "<exact>"` under `dependencies` and `"@types/pg"`, `"@testcontainers/postgresql": "<exact>"` under `devDependencies`, with no `^`/`~` prefixes.

- [ ] **Step 2: Add the two scripts to `package.json`**

In the `"scripts"` block, after `"validate:chunks"`, add:

```json
"db:migrate": "tsx src/retrieval/store/migrate.ts",
"index:corpus": "tsx src/retrieval/index-corpus.ts",
```

- [ ] **Step 3: Create the public-surface stub so `#/retrieval` resolves**

Create `src/retrieval/index.ts`:

```ts
// Public surface for the retrieval domain (#/retrieval).
// Re-exports are added as each module lands in later tasks.
export {}
```

- [ ] **Step 4: Verify typecheck + build still pass**

Run: `pnpm run typecheck`
Expected: PASS (no errors).

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-lock.yaml src/retrieval/index.ts
git commit -m "build(retrieval): add pg + testcontainers deps and store/index scripts"
```

---

## Task 2: The `Embedder` interface + `FakeEmbedder`

The deterministic fake is the engine of cred-free CI: identical text → identical unit vector, **independent of mode** (so a query embedding exactly matches the document embedding of the same text, which the dense search test relies on).

**Files:**

- Create: `src/retrieval/embedder/types.ts`
- Create: `src/retrieval/embedder/fake.ts`
- Test: `src/retrieval/embedder/fake.test.ts`

- [ ] **Step 1: Write the interface**

Create `src/retrieval/embedder/types.ts`:

```ts
export type EmbedMode = 'document' | 'query'

export interface Embedder {
  /** Stable id written to `embeddings.embedder` (e.g. '@cf/baai/bge-m3'). */
  readonly id: string
  /** Vector dimension written to `embeddings.dim`. */
  readonly dim: number
  /** Embed a batch; returns one vector per input, in order. */
  embed(texts: string[], mode: EmbedMode): Promise<number[][]>
}
```

- [ ] **Step 2: Write the failing test**

Create `src/retrieval/embedder/fake.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { FakeEmbedder } from './fake'

describe('FakeEmbedder', () => {
  it('is deterministic: same text → same vector', async () => {
    const e = new FakeEmbedder()
    const [a] = await e.embed(['proof of loss'], 'document')
    const [b] = await e.embed(['proof of loss'], 'document')
    expect(a).toEqual(b)
  })

  it('ignores mode: query and document vectors of the same text match', async () => {
    const e = new FakeEmbedder()
    const [doc] = await e.embed(['claim denial'], 'document')
    const [query] = await e.embed(['claim denial'], 'query')
    expect(query).toEqual(doc)
  })

  it('different text → different vector', async () => {
    const e = new FakeEmbedder()
    const [a] = await e.embed(['arson'], 'document')
    const [b] = await e.embed(['premium'], 'document')
    expect(a).not.toEqual(b)
  })

  it('returns unit-normalized vectors of the configured dimension', async () => {
    const e = new FakeEmbedder(1024)
    const [v] = await e.embed(['anything'], 'document')
    expect(v).toHaveLength(1024)
    const norm = Math.hypot(...v)
    expect(norm).toBeCloseTo(1, 5)
  })

  it('exposes id and dim', () => {
    const e = new FakeEmbedder(8)
    expect(e.id).toBe('fake')
    expect(e.dim).toBe(8)
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `pnpm vitest run src/retrieval/embedder/fake.test.ts`
Expected: FAIL — cannot find module `./fake`.

- [ ] **Step 4: Implement `FakeEmbedder`**

Create `src/retrieval/embedder/fake.ts`:

```ts
import type { Embedder, EmbedMode } from './types'

// FNV-1a → 32-bit seed.
function seedFrom(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0 || 1
}

/**
 * Deterministic, credential-free embedder for CI/tests. NOT semantic — it
 * tests pipeline mechanics (upsert, FTS, KNN ordering), never quality.
 * Mode is ignored so a query vector exactly matches the document vector of
 * the same text.
 */
export class FakeEmbedder implements Embedder {
  readonly id = 'fake'
  readonly dim: number

  constructor(dim = 1024) {
    this.dim = dim
  }

  async embed(texts: string[], _mode: EmbedMode): Promise<number[][]> {
    return texts.map((text) => {
      let s = seedFrom(text)
      const v = new Array<number>(this.dim)
      for (let i = 0; i < this.dim; i++) {
        // LCG (Numerical Recipes) → deterministic pseudo-random in [-1, 1).
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0
        v[i] = (s / 0x100000000) * 2 - 1
      }
      const norm = Math.hypot(...v) || 1
      return v.map((x) => x / norm)
    })
  }
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm vitest run src/retrieval/embedder/fake.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add src/retrieval/embedder/types.ts src/retrieval/embedder/fake.ts src/retrieval/embedder/fake.test.ts
git commit -m "feat(retrieval): Embedder interface + deterministic FakeEmbedder"
```

---

## Task 3: `WorkersAiEmbedder` (real vectors via REST)

Only ever run with a real Cloudflare token (the manual sanity step + Phase B) — never in CI. Cloudflare documents two response shapes across its REST surfaces, so `parseEmbeddings` tolerates **both** and is unit-tested for each.

**Files:**

- Create: `src/retrieval/embedder/workers-ai.ts`
- Test: `src/retrieval/embedder/workers-ai.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/embedder/workers-ai.test.ts`:

```ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkersAiEmbedder, parseEmbeddings } from './workers-ai'

describe('parseEmbeddings', () => {
  it('reads the wrapped REST shape: result.data = number[][]', () => {
    const out = parseEmbeddings({
      result: {
        data: [
          [1, 2],
          [3, 4],
        ],
      },
    })
    expect(out).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('reads the bare shape: data = [{ embedding }]', () => {
    const out = parseEmbeddings({
      data: [{ embedding: [1, 2] }, { embedding: [3, 4] }],
    })
    expect(out).toEqual([
      [1, 2],
      [3, 4],
    ])
  })

  it('throws when no embeddings are present', () => {
    expect(() => parseEmbeddings({})).toThrow(/no embeddings/i)
  })
})

describe('WorkersAiEmbedder', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('POSTs to the model endpoint with a bearer token and returns vectors', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      json: async () => ({ result: { data: [[0.1, 0.2]] } }),
    }))
    vi.stubGlobal('fetch', fetchMock)

    const e = new WorkersAiEmbedder({ accountId: 'acct', apiToken: 'tok' })
    const out = await e.embed(['hello'], 'document')

    expect(out).toEqual([[0.1, 0.2]])
    expect(e.id).toBe('@cf/baai/bge-m3')
    expect(e.dim).toBe(1024)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/baai/bge-m3',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body)).toEqual({ text: ['hello'] })
  })

  it('throws on a non-OK response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 401, text: async () => 'nope' })),
    )
    const e = new WorkersAiEmbedder({ accountId: 'acct', apiToken: 'tok' })
    await expect(e.embed(['hi'], 'document')).rejects.toThrow(/401/)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run src/retrieval/embedder/workers-ai.test.ts`
Expected: FAIL — cannot find module `./workers-ai`.

- [ ] **Step 3: Implement `WorkersAiEmbedder` + `parseEmbeddings`**

Create `src/retrieval/embedder/workers-ai.ts`:

```ts
import type { Embedder, EmbedMode } from './types'

type Embedding = number[] | { embedding: number[] }
export type WorkersAiResponse = {
  result?: { data: Embedding[] }
  data?: Embedding[]
}

export type WorkersAiConfig = {
  accountId: string
  apiToken: string
  model?: string
  dim?: number
}

/** Tolerates both documented Cloudflare response shapes. */
export function parseEmbeddings(json: WorkersAiResponse): number[][] {
  const data = json.result?.data ?? json.data
  if (!data) throw new Error('Workers AI response had no embeddings')
  return data.map((item) => (Array.isArray(item) ? item : item.embedding))
}

export class WorkersAiEmbedder implements Embedder {
  readonly id: string
  readonly dim: number
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/baai/bge-m3'
    this.id = this.model
    this.dim = cfg.dim ?? 1024
  }

  async embed(texts: string[], _mode: EmbedMode): Promise<number[][]> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: texts }),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI embed failed: ${res.status} ${await res.text()}`,
      )
    }
    return parseEmbeddings((await res.json()) as WorkersAiResponse)
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm vitest run src/retrieval/embedder/workers-ai.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/embedder/workers-ai.ts src/retrieval/embedder/workers-ai.test.ts
git commit -m "feat(retrieval): WorkersAiEmbedder with dual-shape response parsing"
```

---

## Task 4: Store domain types + connection factory

**Files:**

- Create: `src/retrieval/store/types.ts`
- Create: `src/retrieval/store/client.ts`
- Test: `src/retrieval/store/client.test.ts`

- [ ] **Step 1: Write the store domain types**

Create `src/retrieval/store/types.ts`:

```ts
import type { Chunk } from '#/shared'

/** What the store returns — its own row↔domain mapping (segments are not stored). */
export type RetrievedChunk = {
  chunkId: string
  corpus: string
  instrument: string
  section: string
  subsectionPath: string[]
  citation: string
  heading: string | null
  contextPrefix: string
  body: string
  charCount: number
  source: Chunk['source']
}

/** One search result. `rank` is 1-based; the next slice's RRF fuses on it. */
export type SearchHit = {
  chunk: RetrievedChunk
  rank: number
  score: number
}

/** Vectors for one embedder, index-aligned to the chunks passed to upsertChunks. */
export type EmbeddedVectors = {
  embedder: string
  dim: number
  vectors: number[][]
}
```

- [ ] **Step 2: Write the failing test**

Create `src/retrieval/store/client.test.ts`:

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPool } from './client'

describe('createPool', () => {
  const saved = process.env.DATABASE_URL
  beforeEach(() => {
    delete process.env.DATABASE_URL
  })
  afterEach(async () => {
    if (saved === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = saved
  })

  it('throws a clear error when no connection string is available', () => {
    expect(() => createPool()).toThrow(/DATABASE_URL/)
  })

  it('accepts an explicit connection string', async () => {
    const pool = createPool('postgres://u:p@localhost:5432/db')
    expect(pool).toBeDefined()
    await pool.end()
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `pnpm vitest run src/retrieval/store/client.test.ts`
Expected: FAIL — cannot find module `./client`.

- [ ] **Step 4: Implement the connection factory**

Create `src/retrieval/store/client.ts`:

```ts
import { Pool } from 'pg'

/**
 * One pool, two connection sources: an explicit string (the Worker passes
 * env.HYPERDRIVE.connectionString in Phase B) or DATABASE_URL in Node.
 */
export function createPool(connectionString?: string): Pool {
  const cs = connectionString ?? process.env.DATABASE_URL
  if (!cs) {
    throw new Error(
      'No connection string: pass one to createPool() or set DATABASE_URL.',
    )
  }
  return new Pool({ connectionString: cs })
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm vitest run src/retrieval/store/client.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 6: Commit**

```bash
git add src/retrieval/store/types.ts src/retrieval/store/client.ts src/retrieval/store/client.test.ts
git commit -m "feat(retrieval): store domain types + pg connection factory"
```

---

## Task 5: Migrations + migration runner

**Files:**

- Create: `src/retrieval/store/migrations/001_chunks.sql`
- Create: `src/retrieval/store/migrations/002_embeddings.sql`
- Create: `src/retrieval/store/migrate.ts`
- Create: `src/retrieval/store/testdb.ts` (shared integration-test helper)
- Test: `src/retrieval/store/migrate.test.ts`

- [ ] **Step 1: Write the chunks migration**

Create `src/retrieval/store/migrations/001_chunks.sql`:

```sql
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS chunks (
  chunk_id        text PRIMARY KEY,
  corpus          text NOT NULL,
  instrument      text NOT NULL,
  section         text NOT NULL,
  subsection_path text[] NOT NULL,
  citation        text NOT NULL,
  heading         text,
  context_prefix  text NOT NULL,
  body            text NOT NULL,
  embedding_input text NOT NULL,
  char_count      int  NOT NULL,
  source          jsonb NOT NULL,
  fts             tsvector GENERATED ALWAYS AS
                    (to_tsvector('english', embedding_input)) STORED
);

CREATE INDEX IF NOT EXISTS chunks_fts_idx ON chunks USING gin (fts);
```

- [ ] **Step 2: Write the embeddings migration**

Create `src/retrieval/store/migrations/002_embeddings.sql`:

```sql
CREATE TABLE IF NOT EXISTS embeddings (
  chunk_id   text NOT NULL REFERENCES chunks(chunk_id) ON DELETE CASCADE,
  embedder   text NOT NULL,
  dim        int  NOT NULL,
  vec        vector(1024) NOT NULL,
  indexed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chunk_id, embedder)
);

CREATE INDEX IF NOT EXISTS embeddings_hnsw_idx
  ON embeddings USING hnsw (vec vector_cosine_ops);
```

- [ ] **Step 3: Write the migration runner**

Create `src/retrieval/store/migrate.ts`:

```ts
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { Pool } from 'pg'
import { createPool } from './client'

const migrationsDir = join(
  dirname(fileURLToPath(import.meta.url)),
  'migrations',
)

/** Apply unapplied `.sql` files in filename order; returns the names applied. */
export async function migrate(pool: Pool): Promise<string[]> {
  await pool.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       name text PRIMARY KEY,
       applied_at timestamptz NOT NULL DEFAULT now()
     )`,
  )
  const done = new Set(
    (
      await pool.query<{ name: string }>('SELECT name FROM schema_migrations')
    ).rows.map((r) => r.name),
  )
  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  const applied: string[] = []
  for (const file of files) {
    if (done.has(file)) continue
    const sql = readFileSync(join(migrationsDir, file), 'utf8')
    const client = await pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(sql)
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [
        file,
      ])
      await client.query('COMMIT')
      applied.push(file)
    } catch (err) {
      await client.query('ROLLBACK')
      throw err
    } finally {
      client.release()
    }
  }
  return applied
}

// CLI entry: `pnpm run db:migrate`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pool = createPool()
  try {
    const applied = await migrate(pool)
    console.log(
      applied.length
        ? `applied: ${applied.join(', ')}`
        : 'no pending migrations',
    )
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 4: Write the shared test-DB helper**

Create `src/retrieval/store/testdb.ts`:

```ts
import { PostgreSqlContainer } from '@testcontainers/postgresql'
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql'
import { Pool } from 'pg'
import { migrate } from './migrate'

export type TestDb = { pool: Pool; stop: () => Promise<void> }

/** Start a throwaway pgvector Postgres, run migrations, return a pool. */
export async function startTestDb(): Promise<TestDb> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    'pgvector/pgvector:pg17',
  ).start()
  const pool = new Pool({ connectionString: container.getConnectionUri() })
  await migrate(pool)
  return {
    pool,
    stop: async () => {
      await pool.end()
      await container.stop()
    },
  }
}
```

- [ ] **Step 5: Write the migration integration test**

Create `src/retrieval/store/migrate.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import { migrate } from './migrate'

describe('migrate (integration)', () => {
  let db: TestDb
  beforeAll(async () => {
    db = await startTestDb()
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('creates the chunks and embeddings tables', async () => {
    const { rows } = await db.pool.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'public' ORDER BY table_name`,
    )
    const names = rows.map((r) => r.table_name)
    expect(names).toContain('chunks')
    expect(names).toContain('embeddings')
  })

  it('enables the vector extension', async () => {
    const { rows } = await db.pool.query(
      `SELECT 1 FROM pg_extension WHERE extname = 'vector'`,
    )
    expect(rows).toHaveLength(1)
  })

  it('is idempotent: a second run applies nothing', async () => {
    const applied = await migrate(db.pool)
    expect(applied).toEqual([])
  })
})
```

- [ ] **Step 6: Run the test to verify it passes (Docker required)**

Run: `pnpm vitest run src/retrieval/store/migrate.test.ts`
Expected: PASS (3 tests). First run pulls `pgvector/pgvector:pg17` (slow).

- [ ] **Step 7: Commit**

```bash
git add src/retrieval/store/migrations src/retrieval/store/migrate.ts src/retrieval/store/testdb.ts src/retrieval/store/migrate.test.ts
git commit -m "feat(retrieval): pgvector + FTS schema, migration runner, test-db helper"
```

---

## Task 6: The store — `upsertChunks`, `denseSearch`, `sparseSearch`

**Files:**

- Create: `src/retrieval/store/chunk-store.ts`
- Test: `src/retrieval/store/chunk-store.test.ts`

- [ ] **Step 1: Write the failing integration test**

Create `src/retrieval/store/chunk-store.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import type { TestDb } from './testdb'
import { startTestDb } from './testdb'
import { denseSearch, sparseSearch, upsertChunks } from './chunk-store'
import { FakeEmbedder } from '../embedder/fake'

function chunkFixture(id: string, text: string, sub: string): Chunk {
  return {
    id,
    anchor: {
      path: {
        jurisdiction: 'CA',
        instrument: 'Ins. Code',
        section: '790.03',
        subsectionPath: [sub],
      },
      citation: `Cal. Ins. Code § 790.03(${sub})`,
    },
    contextPrefix: `Cal. Ins. Code § 790.03; subsection (${sub}):`,
    segments: [
      { citation: `Cal. Ins. Code § 790.03(${sub})`, role: 'anchor', text },
    ],
    text,
    embeddingInput: `Cal. Ins. Code § 790.03; subsection (${sub}):\n${text}`,
    charCount: text.length,
    source: {
      url: 'https://example.test/790.03',
      retrievedDate: '2026-06-06',
      instrument: 'Ins. Code',
      sectionLabel: '§ 790.03',
      sourceDocVersion: '1',
    },
  }
}

describe('chunk-store (integration)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = [
    chunkFixture(
      'inscode-790.03-a',
      'misrepresenting the terms of any policy',
      'a',
    ),
    chunkFixture(
      'inscode-790.03-b',
      'making false or fraudulent statements',
      'b',
    ),
  ]

  beforeAll(async () => {
    db = await startTestDb()
    const vectors = await embedder.embed(
      chunks.map((c) => c.embeddingInput),
      'document',
    )
    await upsertChunks(db.pool, chunks, {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('upsert is idempotent (re-running does not duplicate rows)', async () => {
    const vectors = await embedder.embed(
      chunks.map((c) => c.embeddingInput),
      'document',
    )
    await upsertChunks(db.pool, chunks, {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
    const { rows } = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM chunks',
    )
    expect(rows[0].n).toBe(2)
    const e = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM embeddings',
    )
    expect(e.rows[0].n).toBe(2)
  })

  it('denseSearch returns the exact-match chunk first', async () => {
    const target = chunks[0]
    const [queryVec] = await embedder.embed([target.embeddingInput], 'query')
    const hits = await denseSearch(db.pool, queryVec, 2, embedder.id)
    expect(hits[0].chunk.chunkId).toBe(target.id)
    expect(hits[0].rank).toBe(1)
    expect(hits[0].chunk.citation).toBe(target.anchor.citation)
  })

  it('sparseSearch finds a chunk by a distinctive term', async () => {
    const hits = await sparseSearch(db.pool, 'fraudulent statements', 5)
    expect(hits.map((h) => h.chunk.chunkId)).toContain('inscode-790.03-b')
    expect(hits[0].rank).toBe(1)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run src/retrieval/store/chunk-store.test.ts`
Expected: FAIL — cannot find module `./chunk-store`.

- [ ] **Step 3: Implement the store**

Create `src/retrieval/store/chunk-store.ts`:

```ts
import type { Pool, QueryResultRow } from 'pg'
import type { Chunk } from '#/shared'
import type { EmbeddedVectors, RetrievedChunk, SearchHit } from './types'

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
    await client.query('ROLLBACK')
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
  const { rows } = await pool.query<ChunkRow & { distance: number }>(
    `SELECT ${SELECT_COLS}, e.vec <=> $1::vector AS distance
       FROM embeddings e JOIN chunks c ON c.chunk_id = e.chunk_id
      WHERE e.embedder = $2
      ORDER BY e.vec <=> $1::vector
      LIMIT $3`,
    [vecToSql(queryVec), embedder, k],
  )
  return toHits(rows, (r) => 1 - Number(r.distance))
}

/** Full-text (BM25-style) search over the generated tsvector. */
export async function sparseSearch(
  pool: Pool,
  query: string,
  k: number,
): Promise<SearchHit[]> {
  const { rows } = await pool.query<ChunkRow & { score: number }>(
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
```

> Both read queries alias `chunks AS c` and select via the `c.`-qualified `SELECT_COLS`, so the `chunk_id` column shared by `chunks` and `embeddings` is unambiguous in the `denseSearch` join. The column **names** returned are still the bare names (`chunk_id`, `corpus`, …), so `ChunkRow` / `rowToChunk` are unaffected by the aliasing.

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm vitest run src/retrieval/store/chunk-store.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/store/chunk-store.ts src/retrieval/store/chunk-store.test.ts
git commit -m "feat(retrieval): store upsert + dense/sparse read primitives"
```

---

## Task 7: The `index:corpus` orchestrator

A thin orchestrator: read the committed chunk artifacts → embed → hand rows to `store.upsertChunks`. No SQL, no model logic. The integration test runs it over the **real 227-chunk corpus** with `FakeEmbedder` (cred-free).

**Files:**

- Create: `src/retrieval/index-corpus.ts`
- Test: `src/retrieval/index-corpus.test.ts`

- [ ] **Step 1: Write the failing integration test**

Create `src/retrieval/index-corpus.test.ts`:

```ts
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { TestDb } from './store/testdb'
import { startTestDb } from './store/testdb'
import { indexCorpus, loadChunks } from './index-corpus'
import { denseSearch, sparseSearch } from './store/chunk-store'
import { FakeEmbedder } from './embedder/fake'

const corpusDir = join(process.cwd(), 'corpus', 'ca')

describe('index-corpus (integration)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = loadChunks(corpusDir)

  beforeAll(async () => {
    db = await startTestDb()
    await indexCorpus(db.pool, embedder, chunks)
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('loads the full committed corpus (227 chunks)', () => {
    expect(chunks).toHaveLength(227)
  })

  it('populates one chunk row and one embedding row per chunk, idempotently', async () => {
    await indexCorpus(db.pool, embedder, chunks) // second pass
    const c = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM chunks',
    )
    const e = await db.pool.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM embeddings',
    )
    expect(c.rows[0].n).toBe(227)
    expect(e.rows[0].n).toBe(227)
  })

  it('finds an indexed chunk by its own embedding (dense)', async () => {
    const target = chunks[0]
    const [queryVec] = await embedder.embed([target.embeddingInput], 'query')
    const hits = await denseSearch(db.pool, queryVec, 5, embedder.id)
    expect(hits[0].chunk.chunkId).toBe(target.id)
  })

  it('finds an indexed chunk by its own words (sparse)', async () => {
    const target = chunks[0]
    const words = target.text.split(/\s+/).slice(0, 8).join(' ')
    const hits = await sparseSearch(db.pool, words, 10)
    expect(hits.map((h) => h.chunk.chunkId)).toContain(target.id)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run src/retrieval/index-corpus.test.ts`
Expected: FAIL — cannot find module `./index-corpus`.

- [ ] **Step 3: Implement the orchestrator + CLI**

Create `src/retrieval/index-corpus.ts`:

```ts
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Pool } from 'pg'
import { chunkDocumentSchema, chunkManifestSchema } from '#/shared'
import type { Chunk } from '#/shared'
import { createPool } from './store/client'
import { upsertChunks } from './store/chunk-store'
import { FakeEmbedder } from './embedder/fake'
import { WorkersAiEmbedder } from './embedder/workers-ai'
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

function selectEmbedder(): Embedder {
  if (process.env.EMBEDDER === 'fake') return new FakeEmbedder()
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real embeddings, or EMBEDDER=fake.',
    )
  }
  return new WorkersAiEmbedder({ accountId, apiToken })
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm vitest run src/retrieval/index-corpus.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/index-corpus.ts src/retrieval/index-corpus.test.ts
git commit -m "feat(retrieval): index:corpus orchestrator over the committed CA corpus"
```

---

## Task 8: Public surface + full gate + manual sanity

**Files:**

- Modify: `src/retrieval/index.ts`

- [ ] **Step 1: Export the public surface**

Replace `src/retrieval/index.ts` with:

```ts
// Public surface for the retrieval domain (#/retrieval).
export type { Embedder, EmbedMode } from './embedder/types'
export { FakeEmbedder } from './embedder/fake'
export { WorkersAiEmbedder, parseEmbeddings } from './embedder/workers-ai'

export type { RetrievedChunk, SearchHit, EmbeddedVectors } from './store/types'
export { createPool } from './store/client'
export { migrate } from './store/migrate'
export { upsertChunks, denseSearch, sparseSearch } from './store/chunk-store'

export { loadChunks, indexCorpus } from './index-corpus'
```

- [ ] **Step 2: Verify typecheck, lint, and build**

Run: `pnpm run typecheck && pnpm run lint && pnpm run build`
Expected: all PASS. (Lint enforces the D8 import-boundary rule; build must not pull Postgres/embedding code into the client bundle — it won't, because nothing under `src/routes` imports `#/retrieval` yet.)

- [ ] **Step 3: Run the full canonical gate**

Run: `pnpm check`
Expected: PASS (typecheck + lint + format:check + markdown + all Vitest suites, including the Testcontainers integration suites — Docker must be running).

- [ ] **Step 4: Manual sanity-eyeball with real embeddings (developer-only, needs a Cloudflare token)**

This is the one step that exercises `WorkersAiEmbedder` against the live API and confirms its response parsing. Against a local Postgres+pgvector (`DATABASE_URL` set):

```bash
export DATABASE_URL=postgres://...                  # a local pgvector Postgres
export CLOUDFLARE_ACCOUNT_ID=...  CLOUDFLARE_API_TOKEN=...
pnpm run db:migrate
pnpm run index:corpus            # uses WorkersAiEmbedder (@cf/baai/bge-m3)
```

Expected: `indexed 227 chunks with embedder @cf/baai/bge-m3`. Then in a `psql`/node REPL, run `denseSearch` for a claims-handling question (e.g. "deadline to accept or deny a claim after proof of loss") and confirm the top hits are plausible §2695.7 subsections. _Sane, not scored — scoring is M3._ If the live response shape differs from both parsed shapes, adjust `parseEmbeddings` and re-run its unit test.

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/index.ts
git commit -m "feat(retrieval): expose the retrieval public surface (#/retrieval)"
```

---

## Phase B (follow-up — separable, needs your cloud credentials)

Not TDD steps — this is ops wiring + a one-shot verification on accounts you own. Track as a checklist; split into its own micro-slice if creds aren't ready.

- [x] Create a Supabase project; enable pgvector (`CREATE EXTENSION IF NOT EXISTS vector;` or the dashboard toggle).
- [x] Add a Hyperdrive config in Cloudflare pointing at the Supabase pooled connection string; add the `HYPERDRIVE` binding to `wrangler.jsonc`; run `pnpm run cf-types`.
- [x] Apply migrations against Supabase: `DATABASE_URL=<supabase> pnpm run db:migrate`.
- [x] Index once against Supabase with real embeddings: `DATABASE_URL=<supabase> CLOUDFLARE_ACCOUNT_ID=… CLOUDFLARE_API_TOKEN=… pnpm run index:corpus`.
- [x] Add a tiny Worker route that builds a pool from `env.HYPERDRIVE.connectionString`, embeds a query via `env.AI`, and calls `denseSearch` — confirm sane top-k over Hyperdrive from the Worker runtime (proves `pg` + `nodejs_compat` + Hyperdrive and the in-Worker `env.AI` path the next slice needs).

### Phase B — landed 2026-06-09 (branch `m1-embed-index-phase-b`)

Supabase project stood up with pgvector; `HYPERDRIVE` + `AI` bindings added to `wrangler.jsonc`; migrations applied and **227 chunks indexed against Supabase** with the real `@cf/baai/bge-m3` embedder; `GET /api/retrieve?q=…` (`src/routes/api/retrieve.ts`) embeds the query in-Worker via `env.AI` and returns `denseSearch` top-k over Hyperdrive. **Verified live** on `insurance-compliance-copilot.edshav.workers.dev`: the proof-of-loss-deadline query ranks the **§2695.7(b) 40-day accept/deny subsections** top — confirming the REST-indexed and binding-queried `bge-m3` vectors are compatible (cosine ranking is meaningful across the two transports). `/api/retrieve` is a developer probe, not a product surface — the cited-answer route supersedes it in the generate slice.

Two issues surfaced on first real contact with the live API and were fixed (each test-first):

1. **Workers AI 60k-token request cap.** `index:corpus` embedded all 227 chunks in one `/ai/run` request; `@cf/baai/bge-m3` caps a request at 60k tokens (the corpus is ~162k). `WorkersAiEmbedder` now splits into token-budgeted batches via a pure `planBatches()` helper. The estimator is calibrated to the measured density — this citation-heavy statutory corpus tokenizes at **~1.14 tokens/char**, ~4.5× denser than the usual prose heuristic. Commit `82e51ba`.
2. **Barrel must be Worker-import-safe.** `migrate.ts` resolved its migrations dir at module top-level via `fileURLToPath(import.meta.url)`; the `#/retrieval` barrel re-exports `migrate()`, so importing the public surface ran that line — fatal in the bundled Worker (`import.meta.url` is undefined → crash at module eval, before any handler/try-catch). Deferred into `migrate()`. General rule banked: **module evaluation must be free of environment-specific side effects** so the barrel stays importable at the edge. Commit `027be48`.

**Operational note:** once the `HYPERDRIVE` binding exists, `pnpm dev` will not boot without a local Postgres connection string — set `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE=…` (a dummy value is enough to boot if you only need routes that don't hit the DB). Definitive verification is `pnpm run deploy` + curl, which exercises the real remote Hyperdrive pooler.

---

## Self-review (completed during planning)

- **Spec coverage:** store boundary (Tasks 4–6) · `Embedder` interface + Fake + WorkersAI (Tasks 2–3) · versioned `(chunk_id, embedder)` schema (Task 5) · `index:corpus` orchestrator (Task 7) · dense + sparse read primitives returning `SearchHit` with `rank` (Task 6) · Testcontainers integration preserving local==CI (Tasks 5–8) · public surface + import boundary (Task 8) · Phase B appendix. RRF/rerank/agentic-loop remain out of scope per the spec.
- **Type consistency:** `Embedder.embed(texts, mode)`, `EmbeddedVectors {embedder,dim,vectors}`, `RetrievedChunk` (camelCase, `chunkId`/`body`) vs `Chunk` (ingest-side, `id`/`text`) used consistently; `denseSearch(pool, queryVec, k, embedder)` and `sparseSearch(pool, query, k)` signatures match across store, tests, and the orchestrator.
- **Note:** `RetrievedChunk` is the store's domain type (the spec's `SearchHit { chunk: Chunk }` was shorthand; `segments` aren't stored, so the store maps rows to its own leaner type).

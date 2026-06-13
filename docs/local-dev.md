# Local development — data-access topology

How Postgres + embeddings are reached across the four contexts this project runs in. The short version: **real Supabase is the deployed Worker's store (via the real Hyperdrive pooler); local dev and tests both use Docker pgvector with fake _embeddings_ over the real corpus — tests ephemerally, dev via a standing container — and `env.AI` (Workers AI) is remote in every context except the explicit `FAKE_AI` fake-adapter routes.**

## The four contexts

| Context                                                                                           | Postgres                                                           | Embeddings                                                                        | Reached how                                                                                |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Deployed Worker** (prod)                                                                        | **Supabase** (pgvector)                                            | `env.AI` binding (real `bge-m3`, remote)                                          | Worker → **real Hyperdrive pooler** → Supabase                                             |
| **Local dev** (`pnpm dev`)                                                                        | local **Docker pgvector** (`icc-hitl-pg`)                          | indexed with `FakeEmbedder`; the route's query-embed still hits **real `env.AI`** | Worker → Hyperdrive **local-connection-string mode** (direct, no pooler) → local container |
| **Offline CLIs** (`db:migrate`, `index:corpus`, `retrieve:query`, `answer:query`, `eval:capture`) | `DATABASE_URL` → Supabase; **else the local container by default** | real REST `WorkersAiEmbedder` **or** `EMBEDDER=fake`                              | plain Node + `pg`, no Worker                                                               |
| **Tests** (`pnpm test`)                                                                           | **ephemeral Testcontainers** pgvector                              | `FakeEmbedder` (deterministic)                                                    | Vitest, CI-gated, no creds                                                                 |

## Two clarifications worth keeping straight

1. **It's not the _Worker→Postgres_ path that's deploy-only — it's the _real Hyperdrive pooler_.** The Worker code, `pg`, and `denseSearch` run identically in local dev (in workerd via the Vite plugin). What changes is what's behind `env.HYPERDRIVE.connectionString`: deployed, it's Cloudflare's managed pooler in front of Supabase; locally, Hyperdrive runs in _local-connection-string mode_ and connects **directly** to whatever `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` points at (the local container). That's why `pnpm dev` refuses to boot without a connection string. You _could_ point local dev at Supabase — you just don't, because the local container is faster and creds-free.

2. **"Fake data" means fake _embeddings_, not fake law.** In both the tests and the local-dev container, the corpus text is the **real** 227 CA chunks (real §2695 / §790.03 citations) — only the _vectors_ are `FakeEmbedder` output (deterministic, hashed, non-semantic). So local retrieval exercises the real pipeline mechanics (upsert, FTS, KNN ordering) but **not** real semantic quality. (You can see this directly: a fake-index query for "claim acknowledgement timeline" ranks §2695.2 file-maintenance above §2695.5 — semantically wrong, mechanically fine.)

## Two distinct Docker uses (same image, opposite lifecycles)

- **Ephemeral Testcontainers** — the _test suite_ spins these up and tears them down per run (`pgvector/pgvector:pg17`). This is what keeps "clean local `pnpm check` ⇒ clean CI." Runs on Colima; see the testcontainers setup note.
- **Standing `icc-hitl-pg` container** — a long-lived container for `pnpm dev` and the offline CLIs, managed by the `db:*` scripts in [package.json](../package.json) (plain `docker`, no Compose plugin required). Fresh setup is one command:

  ```sh
  pnpm run db:setup    # db:up (start-or-create the container) → db:bootstrap (migrate + fake-index + seed)
  ```

  - **`pnpm run db:up`** start-or-creates `icc-hitl-pg` (`pgvector/pgvector:pg17`, `127.0.0.1:5544`, trust auth, named volume `icc-hitl-pgdata`) and waits for it to accept connections. It's idempotent: a `docker start` on an already-running container is a no-op, so there's no name collision to manage.
  - **Connection string:** `postgres://postgres:postgres@127.0.0.1:5544/postgres` — the high, Postgres.app-free loopback port that both [wrangler.jsonc](../wrangler.jsonc)'s `localConnectionString` **and** the offline CLIs default to, so no `DATABASE_URL` / `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` override is needed for the everyday path.
  - **Contents after `db:bootstrap`:** migrated, corpus indexed (227 `fake` chunks), register seeded (6 rows). All three steps are idempotent, so re-running is safe; the data lives in the `icc-hitl-pgdata` volume and survives a container restart.

One thing that's **always remote** regardless of context: **`env.AI`** — Workers AI has no local emulation, so any in-Worker query-embedding (e.g. the `/api/retrieve` probe) hits the real API even in `pnpm dev`. The M2 `/api/answer` + `/api/propose` routes sidestep that with `FAKE_AI=1` fake adapters; the raw retrieval probe does not.

## Real and fake embeddings coexist in one store

The `embeddings` table is **multi-embedder by design**: `PRIMARY KEY (chunk_id, embedder)`, and `denseSearch` filters `WHERE embedder = $2` ([src/retrieval/store/chunk-store.ts](../src/retrieval/store/chunk-store.ts)). Embedder ids: `FakeEmbedder.id = 'fake'`, `WorkersAiEmbedder.id = BindingEmbedder.id = '@cf/baai/bge-m3'`.

So a single container can hold **both** a `fake` index and a real `@cf/baai/bge-m3` index without interference — every query only ever matches rows from its own embedder. `pnpm dev` (FAKE_AI=1 → queries as `'fake'`) hits the fake rows; an offline CLI run with real adapters (queries as `'@cf/baai/bge-m3'`) hits the real rows.

### Adding a real index to `icc-hitl-pg` (e.g. for M3 error-analysis)

Error-analysis needs _real_ semantic embeddings (fake vectors cluster nothing real). Add a real index alongside the fake one — this leaves the `fake` rows (and `pnpm dev`) untouched. The CLIs already default to the local container, so only the Workers AI creds are needed:

```sh
export CLOUDFLARE_ACCOUNT_ID=<account-id> CLOUDFLARE_API_TOKEN=<workers-ai-token>
pnpm run index:corpus      # REAL embedder (NO EMBEDDER=fake) → upserts embedder='@cf/baai/bge-m3'
pnpm run retrieve:query "How many days to acknowledge a claim?"   # now ranks §2695.5 top
```

Verify coexistence: `docker exec icc-hitl-pg psql -U postgres -d postgres -tAc "SELECT embedder, count(*) FROM embeddings GROUP BY embedder;"` → `fake|227` **and** `@cf/baai/bge-m3|227`.

The Workers AI token (Workers AI Read/Write on the account) is the only secret needed; the local DB is non-secret. See the [README local-development section](../README.md#local-development) for the per-route commands.

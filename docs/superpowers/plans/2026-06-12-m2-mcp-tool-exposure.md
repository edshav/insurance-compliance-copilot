# MCP Tool Exposure Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Expose the copilot's read + propose capabilities as MCP tools at a single remotely-reachable `POST /api/mcp` endpoint, reusing the existing pipeline/assembly behind shared services and a domain-contract boundary, with no write tool (HITL stays human).

**Architecture:** A stateless, fetch-native MCP Streamable-HTTP endpoint (`@modelcontextprotocol/sdk@1.29.0` `WebStandardStreamableHTTPServerTransport`, `CfWorkerJsonSchemaValidator` for `workerd`) over an `McpServer` with four tools (`ask_compliance_question`, `get_compliance_register`, `propose_clause_fix`, `get_audit_trail`). The per-route orchestration is extracted into `src/server/` service functions consumed by both the routes and the MCP tools. Services return protocol-neutral domain contracts (`AnswerResult`/`ProposalResult`); routes project them to the card view-models, MCP serializes them to tool content.

**Tech Stack:** TanStack Start (React) on Cloudflare Workers · `@modelcontextprotocol/sdk@1.29.0` + `@cfworker/json-schema@4.1.1` · zod 4 · Postgres/pgvector via Hyperdrive · Vitest (+ Testcontainers) · oxlint/oxfmt.

**Design spec:** [2026-06-12-m2-mcp-tool-exposure-design.md](../specs/2026-06-12-m2-mcp-tool-exposure-design.md)

---

## File Structure

| File                                                                     | Responsibility                                                                                                                                |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/routes/api/mcp.ts` (new)                                            | The `/api/mcp` route: build `McpServer` + WebStandard transport per request, `handleRequest`. Task 1 (spike) → Task 5 (real wiring).          |
| `src/workbench/types.ts` (modify)                                        | Add `AnswerResult` / `ProposalResult` domain contracts; `AnswerCardPayload = AnswerResult`; redefine `DiffCardPayload` over `ProposalResult`. |
| `src/workbench/assemble.ts` (modify)                                     | `assemblePayload` → `buildAnswerResult` (returns `AnswerResult`) + transitional alias.                                                        |
| `src/workbench/assemble-diff.ts` (modify)                                | Split into `buildProposalResult` (no `textDiff`) + `toDiffCard` (adds `textDiff`) + transitional alias.                                       |
| `src/workbench/index.ts` (modify)                                        | Export the new contracts + functions.                                                                                                         |
| `src/server/{env,adapters,answer,propose,register,audit,index}.ts` (new) | Worker-only application services shared by routes + MCP.                                                                                      |
| `src/server/services.test.ts` (new)                                      | One Testcontainers integration test covering all four service outcomes.                                                                       |
| `src/mcp/{services,summarize,server,index}.ts` (new)                     | The MCP protocol surface: tool registrations + text summaries + the injected `McpServices` seam.                                              |
| `src/mcp/server.test.ts` (new)                                           | In-memory MCP client ↔ `buildMcpServer(fakeServices)` — protocol-layer tests, no pg/HTTP.                                                     |
| `src/routes/api/{answer,propose,audit}.ts` (modify)                      | Refactor onto the services (Task 6).                                                                                                          |
| `src/retrieval/store/testdb.ts` (modify)                                 | Expose `connectionString` so services (which build their own pool) are testable.                                                              |
| `package.json` / `.oxlintrc.json` (modify)                               | Deps; `#/server` + `#/mcp` import aliases; D8 boundary regex.                                                                                 |
| `DECISIONS.md` / `README.md` / `CLAUDE.md` (modify)                      | D26 + roadmap/status (Task 7).                                                                                                                |

---

## Task 1: Dependencies + Workers-fitness spike (make-or-break)

This proves the SDK's fetch-native transport **and** the `workerd` validation path before any feature code. It is verified manually (workerd routes are not unit-tested in this repo — consistent with `/api/answer`, D23/D24). The route file it creates is the durable transport skeleton; Task 5 swaps its inline tool for the real server.

**Files:**

- Modify: `package.json` (deps)
- Create: `src/routes/api/mcp.ts`

- [ ] **Step 1: Install the SDK + the edge JSON-schema validator (exact-pinned, D9)**

Run:

```bash
pnpm add -E @modelcontextprotocol/sdk@1.29.0 @cfworker/json-schema@4.1.1
```

Expected: both appear under `dependencies` in `package.json` with exact versions (no `^`). `@cfworker/json-schema` is the SDK's optional edge validator peer; we wire it explicitly to avoid the default AJV path (`new Function`/eval, blocked on `workerd`).

- [ ] **Step 2: Confirm the four import paths resolve**

Run:

```bash
pnpm exec tsx -e "import('@modelcontextprotocol/sdk/server/mcp.js').then(m=>console.log('mcp', !!m.McpServer)); import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js').then(m=>console.log('transport', !!m.WebStandardStreamableHTTPServerTransport)); import('@modelcontextprotocol/sdk/validation/cfworker').then(m=>console.log('validator', !!m.CfWorkerJsonSchemaValidator)); import('@modelcontextprotocol/sdk/inMemory.js').then(m=>console.log('inMemory', !!m.InMemoryTransport))"
```

Expected: `mcp true`, `transport true`, `validator true`, `inMemory true`.

- [ ] **Step 3: Write the spike route**

Create `src/routes/api/mcp.ts`:

```ts
import { createFileRoute } from '@tanstack/react-router'

// MCP Streamable-HTTP endpoint (stateless, fetch-native). Worker-only deps
// (the SDK) are dynamically imported inside the handler — the /api/answer
// discipline (no top-level eval of worker-only modules in the route tree).
// SPIKE: a single ping_echo tool to prove the transport + workerd validation.
// Task 5 replaces the inline server with buildMcpServer(real services).

export const Route = createFileRoute('/api/mcp')({
  server: { handlers: { POST: handle, GET: handle, DELETE: handle } },
})

async function handle({ request }: { request: Request }): Promise<Response> {
  const { McpServer } = await import('@modelcontextprotocol/sdk/server/mcp.js')
  const { WebStandardStreamableHTTPServerTransport } =
    await import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js')
  const { CfWorkerJsonSchemaValidator } =
    await import('@modelcontextprotocol/sdk/validation/cfworker')
  const { z } = await import('zod')

  const server = new McpServer(
    { name: 'insurance-compliance-copilot', version: '0.1.0' },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  )
  server.registerTool(
    'ping_echo',
    {
      title: 'Echo',
      description: 'Echo the message back (transport smoke).',
      inputSchema: { msg: z.string() },
    },
    async ({ msg }) => ({ content: [{ type: 'text', text: `echo: ${msg}` }] }),
  )

  const transport = new WebStandardStreamableHTTPServerTransport() // stateless
  await server.connect(transport)
  return transport.handleRequest(request)
}
```

- [ ] **Step 4: Build the worker bundle**

Run: `pnpm run build`
Expected: PASS — the SSR worker bundle compiles with the SDK (no Node-only top-level eval breaks the bundle). If it fails on a Node builtin, note the module and stop — the spike has found a real blocker to resolve before proceeding.

- [ ] **Step 5: Start the dev server and smoke the protocol on workerd**

Run (terminal A): `pnpm dev`
Run (terminal B), `initialize`:

```bash
curl -sS http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'
```

Expected: a JSON-RPC result (possibly SSE-framed as `event: message\ndata: {...}`) carrying `serverInfo` + `capabilities.tools`. If the response says the protocol version is unsupported, re-run with the version it names.

Then `tools/call` (the load-bearing check — input validation, the ajv/eval path, runs on **call**, not list):

```bash
curl -sS http://localhost:3000/api/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"ping_echo","arguments":{"msg":"hi"}}}'
```

Expected: a result with `content: [{ "type":"text", "text":"echo: hi" }]`. A clean response here proves the WebStandard transport, the `CfWorkerJsonSchemaValidator`, and zod-4 arg validation all work on `workerd`. If it throws a validation/eval error, the validator wiring in Step 3 is the fix — confirm `CfWorkerJsonSchemaValidator` is actually passed in `ServerOptions`.

- [ ] **Step 6: Commit**

```bash
git add package.json pnpm-lock.yaml src/routes/api/mcp.ts
git commit -m "feat(m2): MCP endpoint spike — SDK + WebStandard transport on workerd"
```

---

## Task 2: Workbench domain contracts (`AnswerResult` / `ProposalResult`)

Introduce the protocol-neutral domain contracts and split the assembly so the card payload is a projection. Pure, fully unit-tested. Existing routes/components stay green via transitional aliases (removed in Task 6).

**Files:**

- Modify: `src/workbench/types.ts`
- Modify: `src/workbench/assemble.ts`, `src/workbench/assemble.test.ts`
- Modify: `src/workbench/assemble-diff.ts`, `src/workbench/assemble-diff.test.ts`
- Modify: `src/workbench/index.ts`

- [ ] **Step 1: Replace the `AnswerCardPayload` definition with `AnswerResult` + alias**

In `src/workbench/types.ts`, replace the existing `AnswerCardPayload` union (the `kind: 'answered' | 'refused'` block) with:

```ts
/** The protocol-neutral DOMAIN answer contract: the grounded answer (or refusal)
 *  plus the compliance impact (which register clauses the cited law touches).
 *  MCP serializes this; the route projects it to AnswerCardPayload. The M3
 *  streaming agent emits this same shape as a tool-call result. */
export type AnswerResult =
  | {
      kind: 'answered'
      question: string
      answer: string
      claims: CardClaim[]
      passages: CardPassage[] // the evidence set the generator actually saw
      impact: ImpactRow[]
      artifactId: string // the register the impact rows belong to — the propose target
      route: CardRoute
    }
  | {
      kind: 'refused'
      question: string
      reason: RefusalReason
      detail?: string
      route: CardRoute
    }

/** The answer-card view-model. For M2 the card renders the domain result verbatim,
 *  so this is AnswerResult; when the card needs UI-only fields it becomes
 *  `AnswerResult & { …ui }`, filled by a route-side projection then. MCP never
 *  imports this alias — it depends on AnswerResult. */
export type AnswerCardPayload = AnswerResult
```

- [ ] **Step 2: Replace `DiffCardPayload` / `ProposeResponse` with the `ProposalResult` split**

In `src/workbench/types.ts`, replace the existing `DiffCardPayload` and `ProposeResponse` definitions (keep `LawCitation` as-is) with:

```ts
/** The protocol-neutral DOMAIN proposal contract = DiffCardPayload MINUS the UI
 *  word-diff. MCP serializes this; the route projects it to a DiffCardPayload. */
export type ProposalResult =
  | {
      kind: 'proposed'
      clauseRef: string
      diff: ClauseDiff // before/after (clause text + status) + citations + rationale
      citations: LawCitation[] // deduped controlling-law source links
      lawPassages: CardPassage[] // the law the proposer was grounded in
    }
  | { kind: 'no_proposal'; reason: 'unchanged' | 'invalid' }

/** The HITL diff view-model: a proposed ProposalResult plus the card's word diff. */
export type DiffCardPayload = Extract<ProposalResult, { kind: 'proposed' }> & {
  textDiff: DiffSegment[]
}

export type ProposeResponse =
  | DiffCardPayload
  | { kind: 'no_proposal'; reason: 'unchanged' | 'invalid' }
```

- [ ] **Step 3: Rename `assemblePayload` → `buildAnswerResult` (+ alias)**

In `src/workbench/assemble.ts`: change the imported return type and the function name. Replace `import type { AnswerCardPayload, CardPassage } from './types'` with `import type { AnswerResult, CardPassage } from './types'`. Rename the exported function and add the alias (body unchanged):

```ts
export function buildAnswerResult(
  question: string,
  result: AgenticResult,
  register: ComplianceRegister,
): AnswerResult {
  // ...exact existing body, unchanged...
}

/** Transitional alias — removed when /api/answer moves to #/server (Task 6). */
export const assemblePayload = buildAnswerResult
```

- [ ] **Step 4: Update the answer assembly test to the new name**

In `src/workbench/assemble.test.ts`: change `import { assemblePayload } from './assemble'` to `import { buildAnswerResult } from './assemble'`, and replace every `assemblePayload(` call with `buildAnswerResult(`. The assertions are unchanged (`AnswerResult` is structurally identical).

- [ ] **Step 5: Run the answer test**

Run: `pnpm test src/workbench/assemble.test.ts`
Expected: PASS (same assertions, new name).

- [ ] **Step 6: Split `assembleDiffPayload` into `buildProposalResult` + `toDiffCard`**

Replace the body of `src/workbench/assemble-diff.ts` (keep the `normalize`, `dedupeCitations`, `MAX_CLAUSE_CHARS` helpers and the imports; add `ProposalResult`, `ProposeResponse` to the type import from `./types`):

```ts
/** Deterministic guards + DOMAIN proposal assembly. The model authors only the
 *  revised text + rationale; the structured diff (before-state, the human-approved
 *  `conforms` after-status, the row's own citations) is built here. Guard failures
 *  are first-class no_proposal outcomes, never throws. No textDiff here — that is
 *  the card's concern (toDiffCard). */
export function buildProposalResult(
  artifactId: string,
  row: RegisterRow,
  raw: RawProposal,
  lawPassages: CardPassage[],
): ProposalResult {
  const revised = normalize(raw.revisedClauseText)
  const rationale = raw.rationale.trim()
  if (
    revised.length === 0 ||
    revised.length > MAX_CLAUSE_CHARS ||
    rationale.length === 0
  ) {
    return { kind: 'no_proposal', reason: 'invalid' }
  }
  if (normalize(revised) === normalize(row.clauseText)) {
    return { kind: 'no_proposal', reason: 'unchanged' }
  }
  return {
    kind: 'proposed',
    clauseRef: row.clauseRef,
    diff: {
      artifactId,
      rowId: row.id,
      before: { clauseText: row.clauseText, status: row.status },
      after: { clauseText: revised, status: 'conforms' },
      citations: row.controllingCitations,
      rationale,
    },
    citations: dedupeCitations(lawPassages),
    lawPassages,
  }
}

/** Project a domain ProposalResult to the diff card: add the word-level diff the
 *  card renders. Derivable from the diff (before.clauseText → after.clauseText). */
export function toDiffCard(result: ProposalResult): ProposeResponse {
  if (result.kind === 'no_proposal') return result
  return {
    ...result,
    textDiff: wordDiff(
      result.diff.before.clauseText,
      result.diff.after.clauseText,
    ),
  }
}

/** Transitional alias — removed when /api/propose moves to #/server (Task 6). */
export function assembleDiffPayload(
  artifactId: string,
  row: RegisterRow,
  raw: RawProposal,
  lawPassages: CardPassage[],
): ProposeResponse {
  return toDiffCard(buildProposalResult(artifactId, row, raw, lawPassages))
}
```

- [ ] **Step 7: Split the diff assembly test**

In `src/workbench/assemble-diff.test.ts`: add `import { buildProposalResult, toDiffCard } from './assemble-diff'` (keep `assembleDiffPayload` import for now). Add a focused block that tests the split directly:

```ts
describe('buildProposalResult / toDiffCard (domain split)', () => {
  it('buildProposalResult returns a proposed ProposalResult WITHOUT textDiff', () => {
    const out = buildProposalResult('acme-sop', row, raw, lawPassages)
    if (out.kind !== 'proposed') throw new Error('expected a proposal')
    expect('textDiff' in out).toBe(false)
    expect(out.diff.after.clauseText).toBe(raw.revisedClauseText)
    expect(out.citations).toEqual([
      {
        citation: '10 CCR § 2695.5(e)(1)',
        sourceUrl: 'https://law.test/2695.5',
      },
    ])
  })

  it('buildProposalResult returns no_proposal on an unchanged revision', () => {
    const out = buildProposalResult(
      'acme-sop',
      row,
      { revisedClauseText: row.clauseText, rationale: 'no change' },
      lawPassages,
    )
    expect(out).toEqual({ kind: 'no_proposal', reason: 'unchanged' })
  })

  it('toDiffCard adds the word diff to a proposed result', () => {
    const card = toDiffCard(
      buildProposalResult('acme-sop', row, raw, lawPassages),
    )
    if (card.kind !== 'proposed') throw new Error('expected a proposal')
    expect(card.textDiff).toContainEqual({ type: 'del', text: '20' })
    expect(card.textDiff).toContainEqual({ type: 'ins', text: '15' })
  })

  it('toDiffCard passes no_proposal through unchanged', () => {
    expect(toDiffCard({ kind: 'no_proposal', reason: 'invalid' })).toEqual({
      kind: 'no_proposal',
      reason: 'invalid',
    })
  })
})
```

The existing `describe('assembleDiffPayload', …)` block stays (it exercises the alias) — it will be removed with the alias in Task 6.

- [ ] **Step 8: Export the new contracts + functions from the barrel**

In `src/workbench/index.ts`: add `AnswerResult` and `ProposalResult` to the `export type { … } from './types'` list; add `export { buildAnswerResult } from './assemble'` (keep `assemblePayload`); add `export { buildProposalResult, toDiffCard } from './assemble-diff'` (keep `assembleDiffPayload`).

- [ ] **Step 9: Run the workbench tests + typecheck**

Run: `pnpm test src/workbench && pnpm run typecheck`
Expected: PASS. (Components and the answer/propose routes still consume `AnswerCardPayload` / `assemblePayload` / `assembleDiffPayload`, all intact.)

- [ ] **Step 10: Commit**

```bash
git add src/workbench
git commit -m "feat(m2): AnswerResult/ProposalResult domain contracts; split assembly"
```

---

## Task 3: `src/server` shared services

Extract the env→adapters→pool→pipeline→assemble dance into four service functions returning discriminated outcomes. One Testcontainers integration test covers all four.

**Files:**

- Modify: `src/retrieval/store/testdb.ts` (expose `connectionString`)
- Create: `src/server/env.ts`, `adapters.ts`, `answer.ts`, `propose.ts`, `register.ts`, `audit.ts`, `index.ts`
- Create: `src/server/services.test.ts`
- Modify: `package.json` (`#/server` alias), `.oxlintrc.json` (boundary regex)

- [ ] **Step 1: Expose the connection string from the test harness**

In `src/retrieval/store/testdb.ts`: add `connectionString: string` to the `TestDb` type and return it. Change the type to `export type TestDb = { pool: Pool; connectionString: string; stop: () => Promise<void> }`, capture `const connectionString = container.getConnectionUri()`, build the pool from it (`new Pool({ connectionString })`), and include `connectionString` in the returned object.

- [ ] **Step 2: Register the `#/server` alias + boundary rule**

In `package.json` `imports`, add **before** the `"#/*"` line:

```json
"#/server": "./src/server/index.ts",
```

In `.oxlintrc.json`, change the boundary regex to include `server`:

```json
"regex": "^#/(shared|ingest|retrieval|artifact|workbench|server|mcp|agent|evals|observability)/.+",
```

(`mcp` is added now too; it is harmless before `src/mcp` exists and saves a second edit.)

- [ ] **Step 3: Write `env.ts` (the centralized env reads)**

Create `src/server/env.ts`:

```ts
import type { AiRunner } from '#/retrieval'

/** What the services need from the Worker env — the AiRunner, the DB connection
 *  string, and whether to run on the offline fake adapters. `ai` is consumed only
 *  when `fake` is false. */
export type ServiceEnv = {
  ai: AiRunner
  connectionString: string
  fake: boolean
}

/** Minimal structural view of the Worker env (avoids depending on the ambient
 *  generated `Env`; the real `env` satisfies it). */
type WorkerEnv = {
  AI: unknown
  HYPERDRIVE: { connectionString: string }
  FAKE_AI: string
}

/** Fold the per-route env casts (the generated Ai type → the structural AiRunner;
 *  the "" FAKE_AI literal → string) into one place. */
export function serviceEnv(env: WorkerEnv): ServiceEnv {
  return {
    ai: env.AI as AiRunner,
    connectionString: env.HYPERDRIVE.connectionString,
    fake: env.FAKE_AI === '1',
  }
}
```

- [ ] **Step 4: Write `adapters.ts` (fake-or-binding builders)**

Create `src/server/adapters.ts`:

```ts
import {
  BindingEmbedder,
  BindingGenerator,
  BindingLoopReasoner,
  BindingReranker,
  FakeEmbedder,
  FakeGenerator,
  FakeLoopReasoner,
  FakeReranker,
} from '#/retrieval'
import type { Embedder, Generator, LoopReasoner, Reranker } from '#/retrieval'
import { BindingDiffProposer, FakeDiffProposer } from '#/workbench'
import type { DiffProposer } from '#/workbench'
import type { ServiceEnv } from './env'

export type PipelineAdapters = {
  embedder: Embedder
  reranker: Reranker
  generator: Generator
  reasoner: LoopReasoner
}

export function buildPipelineAdapters(cfg: ServiceEnv): PipelineAdapters {
  if (cfg.fake) {
    return {
      embedder: new FakeEmbedder(),
      reranker: new FakeReranker(),
      generator: new FakeGenerator(),
      reasoner: new FakeLoopReasoner(),
    }
  }
  return {
    embedder: new BindingEmbedder(cfg.ai),
    reranker: new BindingReranker(cfg.ai),
    generator: new BindingGenerator(cfg.ai),
    reasoner: new BindingLoopReasoner(cfg.ai),
  }
}

export function buildProposer(cfg: ServiceEnv): DiffProposer {
  return cfg.fake ? new FakeDiffProposer() : new BindingDiffProposer(cfg.ai)
}
```

- [ ] **Step 5: Write `answer.ts`**

Create `src/server/answer.ts`:

```ts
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
```

- [ ] **Step 6: Write `propose.ts`**

Create `src/server/propose.ts`:

```ts
import { chunksByCitation, createPool, loadRow } from '#/retrieval'
import { buildProposalResult } from '#/workbench'
import type { CardPassage, ProposalResult } from '#/workbench'
import { buildProposer } from './adapters'
import type { ServiceEnv } from './env'

export type ProposeOutcome =
  | { ok: true; result: ProposalResult }
  | {
      ok: false
      code: 'not_found' | 'not_conflict' | 'law_unindexed'
      message: string
    }

/** Load the conflicted row, fetch its controlling law BY CITATION from the indexed
 *  corpus (server-grounded), run the proposer → a domain ProposalResult, or a
 *  request-state failure. */
export async function proposeForRow(
  cfg: ServiceEnv,
  target: { artifactId: string; rowId: string },
): Promise<ProposeOutcome> {
  const proposer = buildProposer(cfg)
  const pool = createPool(cfg.connectionString)
  try {
    const row = await loadRow(pool, target.artifactId, target.rowId)
    if (row === null) {
      return { ok: false, code: 'not_found', message: 'Unknown register row.' }
    }
    if (row.status !== 'conflict') {
      return {
        ok: false,
        code: 'not_conflict',
        message: 'Only a clause in conflict can receive a proposed fix.',
      }
    }
    const lists = await Promise.all(
      row.controllingCitations.map((c) => chunksByCitation(pool, c)),
    )
    const seen = new Set<string>()
    const lawPassages: CardPassage[] = []
    for (const chunk of lists.flat()) {
      if (seen.has(chunk.chunkId)) continue
      seen.add(chunk.chunkId)
      lawPassages.push({
        chunkId: chunk.chunkId,
        citation: chunk.citation,
        heading: chunk.heading,
        text: chunk.body,
        sourceUrl: chunk.source.url,
      })
    }
    if (lawPassages.length === 0) {
      return {
        ok: false,
        code: 'law_unindexed',
        message:
          'The controlling law is not in the index — run `pnpm run index:corpus`.',
      }
    }
    const proposal = await proposer.propose({
      clauseRef: row.clauseRef,
      clauseText: row.clauseText,
      passages: lawPassages,
    })
    return {
      ok: true,
      result: buildProposalResult(
        target.artifactId,
        row,
        proposal,
        lawPassages,
      ),
    }
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 7: Write `register.ts` and `audit.ts`**

Create `src/server/register.ts`:

```ts
import { createPool, loadRegister } from '#/retrieval'
import type { ComplianceRegister } from '#/artifact'
import type { ServiceEnv } from './env'

export type RegisterOutcome =
  | { ok: true; register: ComplianceRegister }
  | { ok: false; code: 'not_found'; message: string }

export async function readRegister(
  cfg: ServiceEnv,
  artifactId: string,
): Promise<RegisterOutcome> {
  const pool = createPool(cfg.connectionString)
  try {
    const register = await loadRegister(pool, artifactId)
    if (register === null) {
      return {
        ok: false,
        code: 'not_found',
        message: `Register "${artifactId}" is not seeded — run \`pnpm run seed:register\`.`,
      }
    }
    return { ok: true, register }
  } finally {
    await pool.end()
  }
}
```

Create `src/server/audit.ts`:

```ts
import { createPool, loadAuditTrail } from '#/retrieval'
import type { AuditRecord } from '#/artifact'
import type { ServiceEnv } from './env'

/** The per-row decision history, newest first. An unknown row is an empty trail. */
export async function readAudit(
  cfg: ServiceEnv,
  target: { artifactId: string; rowId: string },
): Promise<AuditRecord[]> {
  const pool = createPool(cfg.connectionString)
  try {
    return await loadAuditTrail(pool, target.artifactId, target.rowId)
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 8: Write the barrel `index.ts`**

Create `src/server/index.ts`:

```ts
// Public surface for the server-only application services (#/server).
export type { ServiceEnv } from './env'
export { serviceEnv } from './env'
export { runAnswer } from './answer'
export { proposeForRow } from './propose'
export type { ProposeOutcome } from './propose'
export { readRegister } from './register'
export type { RegisterOutcome } from './register'
export { readAudit } from './audit'
```

- [ ] **Step 9: Write the integration test (failing first)**

Create `src/server/services.test.ts`:

```ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import { acmeRegister } from '#/artifact'
import {
  FakeEmbedder,
  recordDecision,
  seedRegister,
  upsertChunks,
} from '#/retrieval'
import type { TestDb } from '../retrieval/store/testdb'
import { startTestDb } from '../retrieval/store/testdb'
import type { ServiceEnv } from './env'
import { runAnswer } from './answer'
import { proposeForRow } from './propose'
import { readRegister } from './register'
import { readAudit } from './audit'

// One indexed chunk at 10 CCR § 2695.5(e)(1) — ack-timeline's controlling law,
// containing "15 calendar days" so the FakeDiffProposer rewrites the clause's "20".
const ackLaw: Chunk = {
  id: '10ccr-2695.5-e.1',
  anchor: {
    path: {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.5',
      subsectionPath: ['e', '1'],
    },
    citation: '10 CCR § 2695.5(e)(1)',
  },
  contextPrefix: '10 CCR § 2695.5; subsection (e)(1):',
  segments: [
    {
      citation: '10 CCR § 2695.5(e)(1)',
      role: 'anchor',
      text: 'acknowledge no later than fifteen (15) calendar days',
    },
  ],
  text: 'acknowledge no later than fifteen (15) calendar days',
  embeddingInput:
    '10 CCR § 2695.5(e)(1): acknowledge no later than fifteen (15) calendar days',
  charCount: 51,
  source: {
    url: 'https://law.test/2695.5',
    retrievedDate: '2026-06-12',
    instrument: '10 CCR',
    sectionLabel: '§ 2695.5',
    sourceDocVersion: '1',
  },
}

describe('src/server services (integration)', () => {
  let db: TestDb
  let cfg: ServiceEnv

  beforeAll(async () => {
    db = await startTestDb()
    cfg = { ai: {} as never, connectionString: db.connectionString, fake: true }
    await seedRegister(db.pool, acmeRegister)
    const embedder = new FakeEmbedder()
    const vectors = await embedder.embed([ackLaw.embeddingInput], 'document')
    await upsertChunks(db.pool, [ackLaw], {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('readRegister returns the seeded register; not_found for an unknown id', async () => {
    const ok = await readRegister(cfg, acmeRegister.artifactId)
    expect(ok.ok).toBe(true)
    if (ok.ok)
      expect(ok.register.rows.map((r) => r.id)).toContain('ack-timeline')
    const miss = await readRegister(cfg, 'nope')
    expect(miss).toEqual({
      ok: false,
      code: 'not_found',
      message: expect.stringContaining('not seeded'),
    })
  })

  it('proposeForRow: proposed for a conflict row with indexed law', async () => {
    const out = await proposeForRow(cfg, {
      artifactId: acmeRegister.artifactId,
      rowId: 'ack-timeline',
    })
    expect(out.ok).toBe(true)
    if (out.ok && out.result.kind === 'proposed') {
      expect(out.result.diff.after.clauseText).toContain('15')
      expect(out.result.diff.after.status).toBe('conforms')
    } else {
      throw new Error('expected a proposed result')
    }
  })

  it('proposeForRow: not_conflict / not_found / law_unindexed', async () => {
    expect(
      (
        await proposeForRow(cfg, {
          artifactId: acmeRegister.artifactId,
          rowId: 'comms-response',
        })
      ).ok,
    ).toBe(false)
    expect(
      await proposeForRow(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'comms-response',
      }),
    ).toMatchObject({ code: 'not_conflict' })
    expect(
      await proposeForRow(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'nope',
      }),
    ).toMatchObject({ code: 'not_found' })
    // denial-basis is a conflict row whose law (2695.7(b)(1), 790.03(h)(13)) is NOT indexed.
    expect(
      await proposeForRow(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'denial-basis',
      }),
    ).toMatchObject({ code: 'law_unindexed' })
  })

  it('runAnswer returns a well-formed AnswerResult over the indexed+seeded store', async () => {
    const result = await runAnswer(cfg, 'How many days to acknowledge a claim?')
    expect(['answered', 'refused']).toContain(result.kind)
    expect(result.question).toBe('How many days to acknowledge a claim?')
    expect(result.route).toBeDefined()
    if (result.kind === 'answered') {
      expect(result.artifactId).toBe(acmeRegister.artifactId)
      expect(Array.isArray(result.impact)).toBe(true)
    }
  })

  it('readAudit is empty before a decision and records after', async () => {
    expect(
      await readAudit(cfg, {
        artifactId: acmeRegister.artifactId,
        rowId: 'denial-basis',
      }),
    ).toEqual([])
    const denial = acmeRegister.rows.find((r) => r.id === 'denial-basis')!
    await recordDecision(db.pool, {
      decision: 'reject',
      diff: {
        artifactId: acmeRegister.artifactId,
        rowId: 'denial-basis',
        before: { clauseText: denial.clauseText, status: 'conflict' },
        after: {
          clauseText: `${denial.clauseText} (revised)`,
          status: 'conforms',
        },
        citations: denial.controllingCitations,
        rationale: 'test reject',
      },
    })
    const trail = await readAudit(cfg, {
      artifactId: acmeRegister.artifactId,
      rowId: 'denial-basis',
    })
    expect(trail).toHaveLength(1)
    expect(trail[0].decision).toBe('reject')
  })
})
```

- [ ] **Step 10: Run the integration test**

Run: `pnpm test src/server/services.test.ts`
Expected: PASS (5 tests). If `chunksByCitation`/`upsertChunks`/`recordDecision` field shapes differ from the fixture, fix the fixture to match — cross-check against `src/retrieval/store/chunks-by-citation.test.ts` (chunk shape) and `register-store.test.ts` (`recordDecision` input).

- [ ] **Step 11: Typecheck, lint, commit**

Run: `pnpm run typecheck && pnpm run lint`
Expected: PASS (the `#/server` alias resolves; no boundary violations).

```bash
git add src/server src/retrieval/store/testdb.ts package.json .oxlintrc.json
git commit -m "feat(m2): src/server application services shared by routes + MCP"
```

---

## Task 4: `src/mcp` server (the protocol surface)

Build `buildMcpServer(services)` with the four tools and text summaries; test it with the SDK's in-memory client and fake services (no pg, no HTTP, no env).

**Files:**

- Create: `src/mcp/services.ts`, `src/mcp/summarize.ts`, `src/mcp/server.ts`, `src/mcp/index.ts`
- Create: `src/mcp/server.test.ts`
- Modify: `package.json` (`#/mcp` alias)

- [ ] **Step 1: Register the `#/mcp` alias**

In `package.json` `imports`, add **before** `"#/*"`:

```json
"#/mcp": "./src/mcp/index.ts",
```

(The `.oxlintrc.json` regex already includes `mcp` from Task 3 Step 2.)

- [ ] **Step 2: Write the injected service seam**

Create `src/mcp/services.ts`:

```ts
import type { ProposeOutcome, RegisterOutcome } from '#/server'
import type { AnswerResult } from '#/workbench'
import type { AuditRecord } from '#/artifact'

/** The capabilities the MCP tools call. Injected into buildMcpServer so the
 *  protocol layer is testable with fakes (no env / pg / HTTP). */
export type McpServices = {
  ask(question: string): Promise<AnswerResult>
  register(artifactId: string): Promise<RegisterOutcome>
  propose(t: { artifactId: string; rowId: string }): Promise<ProposeOutcome>
  audit(t: { artifactId: string; rowId: string }): Promise<AuditRecord[]>
}
```

- [ ] **Step 3: Write the text summaries**

Create `src/mcp/summarize.ts`:

```ts
import type { AnswerResult, ProposalResult } from '#/workbench'
import type { AuditRecord, ComplianceRegister } from '#/artifact'

export function summarizeAnswer(r: AnswerResult): string {
  if (r.kind === 'refused') {
    return `REFUSED (${r.reason})${r.detail ? `: ${r.detail}` : ''}`
  }
  const cites = [...new Set(r.claims.map((c) => c.citation))].join('; ')
  const impacted = r.impact
    .map((row) => `${row.clauseRef} [${row.status}]`)
    .join(', ')
  return `${r.answer}\n\nCitations: ${cites || '(none)'}\nImpacted clauses: ${impacted || '(none)'}`
}

export function summarizeRegister(reg: ComplianceRegister): string {
  return reg.rows
    .map((row) => `${row.id} · ${row.clauseRef} · ${row.status}`)
    .join('\n')
}

export function summarizeProposal(r: ProposalResult): string {
  if (r.kind === 'no_proposal') return `No proposal (${r.reason}).`
  const cites = r.citations.map((c) => c.citation).join('; ')
  return `${r.clauseRef}\n- before: ${r.diff.before.clauseText}\n+ after:  ${r.diff.after.clauseText}\nWhy: ${r.diff.rationale}\nGrounded in: ${cites}`
}

export function summarizeAudit(records: AuditRecord[]): string {
  if (records.length === 0) return 'No decisions recorded.'
  return records
    .map(
      (rec) =>
        `${rec.decision === 'accept' ? '✓ accepted' : '✗ rejected'} · ${rec.createdAt} · ${rec.diff.before.clauseText} → ${rec.diff.after.clauseText}`,
    )
    .join('\n')
}
```

- [ ] **Step 4: Write `buildMcpServer`**

Create `src/mcp/server.ts`:

```ts
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/cfworker'
import { z } from 'zod'
import { acmeRegister } from '#/artifact'
import type { McpServices } from './services'
import {
  summarizeAnswer,
  summarizeAudit,
  summarizeProposal,
  summarizeRegister,
} from './summarize'

/** Build the MCP server: four read + propose tools over the injected services.
 *  No write tool — the accept/reject is a human action in the workbench (D6).
 *  CfWorkerJsonSchemaValidator runs in Node (tests) AND workerd (route) without
 *  eval, so the same wiring is portable. */
export function buildMcpServer(services: McpServices): McpServer {
  const server = new McpServer(
    { name: 'insurance-compliance-copilot', version: '0.1.0' },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  )

  server.registerTool(
    'ask_compliance_question',
    {
      title: 'Ask a compliance question',
      description:
        'Answer a California claims-handling compliance question, grounded in cited statute/regulation passages (Cal. Ins. Code §790.03, 10 CCR §2695). Returns the cited answer, the evidence passages, and which compliance-register clauses the cited law touches — or a refusal when retrieval does not support an answer.',
      inputSchema: { question: z.string().min(1).max(500) },
    },
    async ({ question }) => {
      const result = await services.ask(question)
      return {
        content: [{ type: 'text', text: summarizeAnswer(result) }],
        structuredContent: result,
      }
    },
  )

  server.registerTool(
    'get_compliance_register',
    {
      title: 'Get the compliance register',
      description:
        'List the compliance-register rows (SOP clauses) with their conformance status and controlling citations. Rows with status "conflict" are the candidates for propose_clause_fix. Omit artifactId to read the seeded demo register.',
      inputSchema: { artifactId: z.string().optional() },
    },
    async ({ artifactId }) => {
      const outcome = await services.register(
        artifactId ?? acmeRegister.artifactId,
      )
      if (!outcome.ok) {
        return {
          content: [{ type: 'text', text: outcome.message }],
          isError: true,
        }
      }
      return {
        content: [{ type: 'text', text: summarizeRegister(outcome.register) }],
        structuredContent: outcome.register,
      }
    },
  )

  server.registerTool(
    'propose_clause_fix',
    {
      title: 'Propose a fix for a conflicted clause',
      description:
        'For a register row in conflict, draft a minimal revision of the SOP clause to conform to its controlling law (fetched by citation from the indexed corpus — server-grounded). Returns the proposed before/after diff, rationale, and grounding passages. Writes nothing: a human accepts or rejects the diff in the workbench.',
      inputSchema: { artifactId: z.string().min(1), rowId: z.string().min(1) },
    },
    async ({ artifactId, rowId }) => {
      const outcome = await services.propose({ artifactId, rowId })
      if (!outcome.ok) {
        return {
          content: [{ type: 'text', text: outcome.message }],
          isError: true,
        }
      }
      return {
        content: [{ type: 'text', text: summarizeProposal(outcome.result) }],
        structuredContent: outcome.result,
      }
    },
  )

  server.registerTool(
    'get_audit_trail',
    {
      title: 'Get a clause decision history',
      description:
        'Return the append-only decision history (accept/reject of proposed fixes) for one register row, newest first.',
      inputSchema: { artifactId: z.string().min(1), rowId: z.string().min(1) },
    },
    async ({ artifactId, rowId }) => {
      const records = await services.audit({ artifactId, rowId })
      return {
        content: [{ type: 'text', text: summarizeAudit(records) }],
        structuredContent: { records },
      }
    },
  )

  return server
}
```

- [ ] **Step 5: Write the barrel**

Create `src/mcp/index.ts`:

```ts
// Public surface for the MCP protocol domain (#/mcp).
export { buildMcpServer } from './server'
export type { McpServices } from './services'
```

- [ ] **Step 6: Write the in-memory protocol test (failing first)**

Create `src/mcp/server.test.ts`:

```ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, describe, expect, it } from 'vitest'
import { acmeRegister } from '#/artifact'
import type { AnswerResult, ProposalResult } from '#/workbench'
import type { AuditRecord, ComplianceRegister } from '#/artifact'
import type { ProposeOutcome, RegisterOutcome } from '#/server'
import type { McpServices } from './services'
import { buildMcpServer } from './server'

const answered: AnswerResult = {
  kind: 'answered',
  question: 'q',
  answer: 'Acknowledge within 15 days.',
  claims: [
    {
      text: 'Acknowledge within 15 days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'fifteen',
      chunkId: 'c1',
    },
  ],
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'fifteen (15) calendar days',
      sourceUrl: 'https://law.test/x',
    },
  ],
  impact: [
    {
      rowId: 'ack-timeline',
      clauseRef: '§1.2',
      clauseText: '...20...',
      status: 'conflict',
      matches: [],
    },
  ],
  artifactId: acmeRegister.artifactId,
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

const proposed: ProposalResult = {
  kind: 'proposed',
  clauseRef: '§1.2',
  diff: {
    artifactId: acmeRegister.artifactId,
    rowId: 'ack-timeline',
    before: { clauseText: '...20...', status: 'conflict' },
    after: { clauseText: '...15...', status: 'conforms' },
    citations: [
      {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section: '2695.5',
        subsectionPath: ['e', '1'],
      },
    ],
    rationale: '15 days max.',
  },
  citations: [
    { citation: '10 CCR § 2695.5(e)(1)', sourceUrl: 'https://law.test/x' },
  ],
  lawPassages: [],
}

function fakeServices(over: Partial<McpServices> = {}): McpServices {
  return {
    ask: async () => answered,
    register: async (): Promise<RegisterOutcome> => ({
      ok: true,
      register: acmeRegister as ComplianceRegister,
    }),
    propose: async (): Promise<ProposeOutcome> => ({
      ok: true,
      result: proposed,
    }),
    audit: async (): Promise<AuditRecord[]> => [],
    ...over,
  }
}

async function connect(services: McpServices): Promise<Client> {
  const [clientT, serverT] = InMemoryTransport.createLinkedPair()
  await buildMcpServer(services).connect(serverT)
  const client = new Client({ name: 'test', version: '0' })
  await client.connect(clientT)
  return client
}

describe('buildMcpServer (in-memory protocol)', () => {
  let client: Client
  beforeEach(async () => {
    client = await connect(fakeServices())
  })

  it('lists exactly the four read + propose tools (no decide/write tool)', async () => {
    const { tools } = await client.listTools()
    const names = tools.map((t) => t.name).sort()
    expect(names).toEqual([
      'ask_compliance_question',
      'get_audit_trail',
      'get_compliance_register',
      'propose_clause_fix',
    ])
    expect(names).not.toContain('decide')
  })

  it('ask_compliance_question returns the AnswerResult as structuredContent + a text summary', async () => {
    const res = await client.callTool({
      name: 'ask_compliance_question',
      arguments: { question: 'How many days?' },
    })
    expect(res.structuredContent).toEqual(answered)
    expect((res.content as { type: string; text: string }[])[0].text).toContain(
      'Acknowledge within 15 days.',
    )
    expect(res.isError).toBeFalsy()
  })

  it('rejects a missing/oversized question via the input schema', async () => {
    const res = await client.callTool({
      name: 'ask_compliance_question',
      arguments: {},
    })
    expect(res.isError).toBe(true)
  })

  it('get_compliance_register defaults artifactId to the seeded register', async () => {
    let received: string | undefined
    const c = await connect(
      fakeServices({
        register: async (id) => {
          received = id
          return { ok: true, register: acmeRegister as ComplianceRegister }
        },
      }),
    )
    await c.callTool({ name: 'get_compliance_register', arguments: {} })
    expect(received).toBe(acmeRegister.artifactId)
  })

  it('propose_clause_fix maps a not_conflict outcome to an isError result', async () => {
    const c = await connect(
      fakeServices({
        propose: async () => ({
          ok: false,
          code: 'not_conflict',
          message: 'Only a clause in conflict can receive a proposed fix.',
        }),
      }),
    )
    const res = await c.callTool({
      name: 'propose_clause_fix',
      arguments: { artifactId: 'a', rowId: 'r' },
    })
    expect(res.isError).toBe(true)
    expect((res.content as { type: string; text: string }[])[0].text).toContain(
      'conflict',
    )
  })

  it('propose_clause_fix returns the ProposalResult as structuredContent', async () => {
    const res = await client.callTool({
      name: 'propose_clause_fix',
      arguments: { artifactId: 'a', rowId: 'ack-timeline' },
    })
    expect(res.structuredContent).toEqual(proposed)
    expect(
      (res.structuredContent as ProposalResult & { textDiff?: unknown })
        .textDiff,
    ).toBeUndefined()
  })

  it('get_audit_trail wraps the records array as structuredContent', async () => {
    const res = await client.callTool({
      name: 'get_audit_trail',
      arguments: { artifactId: 'a', rowId: 'r' },
    })
    expect(res.structuredContent).toEqual({ records: [] })
  })
})
```

- [ ] **Step 7: Run the protocol test**

Run: `pnpm test src/mcp/server.test.ts`
Expected: PASS (7 tests). If the client method names differ (`listTools`/`callTool`) or the result field is `structuredContent`, reconcile against the SDK client typings (`node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.d.ts`) — the names above match v1.29.0.

- [ ] **Step 8: Typecheck, lint, commit**

Run: `pnpm run typecheck && pnpm run lint`
Expected: PASS.

```bash
git add src/mcp package.json
git commit -m "feat(m2): MCP server — 4 read+propose tools over injected services"
```

---

## Task 5: Wire the `/api/mcp` route to the real services

Replace the spike's inline `ping_echo` server with `buildMcpServer(real services)`. Manual workerd smoke (no unit test — workerd route).

**Files:**

- Modify: `src/routes/api/mcp.ts`

- [ ] **Step 1: Replace the handler body**

Rewrite `src/routes/api/mcp.ts`:

```ts
import { createFileRoute } from '@tanstack/react-router'

// MCP Streamable-HTTP endpoint (stateless, fetch-native). Read + propose tools
// only — no write tool; the accept/reject stays a human action in the workbench
// (D6). Worker-only deps (cloudflare:workers, #/server (pg), #/mcp, the SDK) are
// dynamically imported inside the handler — the /api/answer discipline.

export const Route = createFileRoute('/api/mcp')({
  server: { handlers: { POST: handle, GET: handle, DELETE: handle } },
})

async function handle({ request }: { request: Request }): Promise<Response> {
  const { env } = await import('cloudflare:workers')
  const { serviceEnv, runAnswer, proposeForRow, readRegister, readAudit } =
    await import('#/server')
  const { buildMcpServer } = await import('#/mcp')
  const { WebStandardStreamableHTTPServerTransport } =
    await import('@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js')

  const cfg = serviceEnv(env)
  const server = buildMcpServer({
    ask: (question) => runAnswer(cfg, question),
    register: (artifactId) => readRegister(cfg, artifactId),
    propose: (target) => proposeForRow(cfg, target),
    audit: (target) => readAudit(cfg, target),
  })
  const transport = new WebStandardStreamableHTTPServerTransport() // stateless
  await server.connect(transport)
  return transport.handleRequest(request)
}
```

- [ ] **Step 2: Build**

Run: `pnpm run build`
Expected: PASS.

- [ ] **Step 3: Manual end-to-end smoke with the MCP Inspector**

Prereq: a local pgvector store, migrated + indexed (`EMBEDDER=fake`) + seeded, and `FAKE_AI=1` in `.dev.vars` (see README local-dev). Run (terminal A): `pnpm dev`. Run (terminal B):

```bash
npx @modelcontextprotocol/inspector
```

In the Inspector UI: Transport = **Streamable HTTP**, URL = `http://localhost:3000/api/mcp`, Connect. Then:

1. **List Tools** → the four tools appear, no `decide`.
2. `get_compliance_register` (no args) → register rows; note a `conflict` row id (e.g. `ack-timeline`).
3. `ask_compliance_question` → a cited answer (or refusal) card payload + the impact rows.
4. `propose_clause_fix` { artifactId: `acme-first-party-claims-sop`, rowId: `ack-timeline` } → a `proposed` ProposalResult (no `textDiff`).
5. `get_audit_trail` { same args } → the trail (empty or prior decisions).
   Expected: each returns structuredContent + a readable text summary; `propose_clause_fix` on a `conforms` row returns an isError result.

- [ ] **Step 4: Commit**

```bash
git add src/routes/api/mcp.ts
git commit -m "feat(m2): wire /api/mcp to the real read+propose services"
```

---

## Task 6: Refactor the existing routes onto the services

Move `/api/answer`, `/api/propose`, `/api/audit` onto `#/server`; remove the transitional assembly aliases. The routes' client-facing JSON is unchanged.

**Files:**

- Modify: `src/routes/api/answer.ts`, `src/routes/api/propose.ts`, `src/routes/api/audit.ts`
- Modify: `src/workbench/assemble.ts`, `src/workbench/assemble-diff.ts`, `src/workbench/index.ts`, `src/workbench/assemble-diff.test.ts`

- [ ] **Step 1: Refactor `/api/answer`**

Replace the `try { … }` block body of the POST handler in `src/routes/api/answer.ts` (keep the `readQuestion` guard + the 400s + the `catch`) with:

```ts
try {
  const { env } = await import('cloudflare:workers')
  const { serviceEnv, runAnswer } = await import('#/server')
  return Response.json(await runAnswer(serviceEnv(env), question))
} catch (err) {
  console.error('POST /api/answer failed:', err)
  return Response.json(
    { error: 'Answering failed. Please try again.' },
    { status: 500 },
  )
}
```

Remove the now-unused `import type { AiRunner } from '#/retrieval'` at the top.

- [ ] **Step 2: Refactor `/api/propose`**

Replace the inner `try { … }` block of the POST handler in `src/routes/api/propose.ts` (keep the `readTarget` guard + 400s + `catch`) with:

```ts
try {
  const { env } = await import('cloudflare:workers')
  const { serviceEnv, proposeForRow } = await import('#/server')
  const { toDiffCard } = await import('#/workbench')
  const outcome = await proposeForRow(serviceEnv(env), target)
  if (!outcome.ok) {
    const status = outcome.code === 'not_found' ? 404 : 422
    return Response.json({ error: outcome.message }, { status })
  }
  return Response.json(toDiffCard(outcome.result))
} catch (err) {
  console.error('POST /api/propose failed:', err)
  return Response.json(
    { error: 'Proposing a fix failed. Please try again.' },
    { status: 500 },
  )
}
```

Remove the now-unused top-level `import type { AiRunner } from '#/retrieval'` and `import type { CardPassage } from '#/workbench'`.

- [ ] **Step 3: Refactor `/api/audit`**

Replace the inner `try { … }` block of the GET handler in `src/routes/api/audit.ts` with:

```ts
try {
  const { env } = await import('cloudflare:workers')
  const { serviceEnv, readAudit } = await import('#/server')
  const records = await readAudit(serviceEnv(env), target)
  return Response.json({ records })
} catch (err) {
  console.error('GET /api/audit failed:', err)
  return Response.json(
    { error: 'Loading the audit trail failed. Please try again.' },
    { status: 500 },
  )
}
```

- [ ] **Step 4: Remove the transitional aliases**

In `src/workbench/assemble.ts`: delete `export const assemblePayload = buildAnswerResult`.
In `src/workbench/assemble-diff.ts`: delete the `assembleDiffPayload` function.
In `src/workbench/index.ts`: remove `assemblePayload` and `assembleDiffPayload` from the exports (keep `buildAnswerResult`, `buildProposalResult`, `toDiffCard`).
In `src/workbench/assemble-diff.test.ts`: delete the old `describe('assembleDiffPayload', …)` block and its `assembleDiffPayload` import (the `buildProposalResult`/`toDiffCard` block from Task 2 Step 7 stays). The shared `row`/`lawPassages`/`raw` fixtures remain (used by the new block).

- [ ] **Step 5: Verify nothing else imports the aliases**

Run: `grep -rn "assemblePayload\|assembleDiffPayload" src`
Expected: no matches.

- [ ] **Step 6: Full gate + manual route smoke**

Run: `pnpm check`
Expected: PASS (typecheck, lint, format:check, all tests). Then a manual smoke (with the local store + `FAKE_AI=1`, `pnpm dev`): `POST /api/answer` returns a card; `POST /api/propose` on `ack-timeline` returns a diff card with `textDiff`; `GET /api/audit` returns the trail — byte-compatible with before.

- [ ] **Step 7: Commit**

```bash
git add src/routes/api src/workbench
git commit -m "refactor(m2): route /api/answer,propose,audit through #/server; drop assembly aliases"
```

---

## Task 7: Documentation (D26 + README + CLAUDE)

**Files:**

- Modify: `DECISIONS.md`, `README.md`, `CLAUDE.md`

- [ ] **Step 1: Add D26 to `DECISIONS.md`**

After the D25 block (before the `---` that precedes "First-build-task resolutions"), add a `## D26 — M2 MCP tool exposure …` entry summarizing: stateless fetch-native Streamable-HTTP at `POST /api/mcp` on stable `@modelcontextprotocol/sdk@1.29.0` `WebStandardStreamableHTTPServerTransport` + `CfWorkerJsonSchemaValidator` (no alpha, no Node shim, no Durable Object); the read + propose tool surface with **no write tool** (HITL is structural); the `src/server` service extraction shared by routes + MCP; the `AnswerResult`/`ProposalResult` domain-contract boundary (MCP never depends on the card view-models); reads as tools (not resources) and no `outputSchema` (deferred-additive); no auth (D24 demo-tier caveat); the Gemini provider-routed consumer (D9/D11) is M3. Note the verification finding (fetch-native transport ships on stable, resolving the alpha-vs-Node-shim fork) and the rejected alternatives (write tool, hand-rolled JSON-RPC, `McpAgent`). Match the prose style of D24/D25.

- [ ] **Step 2: Update `README.md`**

Tick the roadmap box: `  - [x] MCP tool exposure`. Update the M2 status line (`status` blockquote + "What it is"/local-dev prose) to note the four MCP tools at `POST /api/mcp` and that MCP is now landed. Add an MCP-Inspector line to local-dev: `npx @modelcontextprotocol/inspector` → Streamable HTTP → `http://localhost:3000/api/mcp`.

- [ ] **Step 3: Update `CLAUDE.md`**

Advance the status line (M2's MCP slice landed; M2 complete → M3 next). Note `POST /api/mcp`, `src/server`, and `src/mcp` in the Layout section, and `@modelcontextprotocol/sdk` in the stack. Update "M2's next slice is MCP tool exposure" to reflect completion.

- [ ] **Step 4: Format + commit**

Run: `pnpm run format && pnpm run format:check`
Expected: PASS.

```bash
git add DECISIONS.md README.md CLAUDE.md
git commit -m "docs(m2): D26 MCP tool exposure; README roadmap + CLAUDE status"
```

---

## Task 8: Final verification + PR

- [ ] **Step 1: Run the full canonical gate**

Run: `pnpm check`
Expected: PASS (typecheck + lint + format:check + all tests, including the new `src/server` integration + `src/mcp` protocol suites).

- [ ] **Step 2: Confirm the deploy-readiness build**

Run: `pnpm run build`
Expected: PASS (the worker bundle with the SDK).

- [ ] **Step 3: End-to-end agent-loop smoke via MCP Inspector**

With the local store seeded + indexed and `pnpm dev` running, drive the centerpiece loop through the Inspector (Task 5 Step 3): `get_compliance_register` → pick a `conflict` row → `ask_compliance_question` → `propose_clause_fix` → confirm a `proposed` diff is returned and **nothing is written** (the register is unchanged; the human accept happens only in the workbench UI). Confirm `get_audit_trail` reflects only workbench decisions.

- [ ] **Step 4: Push and open the PR**

```bash
git push -u origin m2/mcp-tool-exposure
gh pr create --fill --base main
```

PR body: summarize the slice (read+propose MCP surface, no write tool; `src/server` extraction; domain-contract boundary), link the design spec, and note the manual MCP-Inspector verification. Use the finishing-a-development-branch skill to decide merge.

---

## Self-Review

**Spec coverage:**

- `POST /api/mcp` stateless WebStandard transport → Tasks 1, 5. ✓
- Four read+propose tools, no write tool → Task 4 (`buildMcpServer`) + Task 4 test asserts no `decide`. ✓
- Service extraction → `src/server` (Task 3); routes refactored (Task 6); `decide` untouched. ✓
- `serviceEnv` centralizes env reads → Task 3 Step 3. ✓
- Domain contracts `AnswerResult`/`ProposalResult`; routes project to card; MCP serializes domain → Task 2 + Task 4 (structuredContent) + Task 6 (`toDiffCard` at route). ✓
- Tools return text + structuredContent; input zod schema; no outputSchema → Task 4. ✓
- Error mapping (isError vs throw; no_proposal is non-error) → Task 4 (server) + Task 6 (route status). ✓
- `get_compliance_register` defaults artifactId → Task 4 + its test. ✓
- Workers-fitness (cfworker validator, build+dev smoke on `tools/call`) → Task 1. ✓
- In-memory protocol tests + service integration tests → Tasks 4, 3. ✓
- D26 + README + CLAUDE → Task 7. ✓
- Dependency `@modelcontextprotocol/sdk@1.29.0` + `@cfworker/json-schema@4.1.1`; `#/server`/`#/mcp` aliases; boundary regex → Tasks 1, 3, 4. ✓
- No new wrangler binding → unchanged (reuses `AI` + `HYPERDRIVE`). ✓

**Type consistency:** `ServiceEnv` (env.ts) ↔ `serviceEnv`/`runAnswer`/`proposeForRow`/`readRegister`/`readAudit` signatures ↔ `McpServices` (mcp/services.ts) ↔ the route's injected closures all agree. `ProposeOutcome`/`RegisterOutcome` are defined once in `#/server` and imported (type-only) by `#/mcp`. `AnswerResult`/`ProposalResult` defined in `#/workbench`, consumed by `#/server` (returns) and `#/mcp` (serializes). `DiffCardPayload = Extract<ProposalResult,{kind:'proposed'}> & { textDiff }` is structurally identical to the prior definition (components unaffected). `buildAnswerResult`/`buildProposalResult`/`toDiffCard` names consistent across Tasks 2–6.

**Placeholder scan:** every code step shows complete code; the one conditional (cfworker validator fallback) is wired proactively in Task 1, not deferred. The runAnswer integration assertion is structural by design (impact correctness is unit-tested in Task 2) — documented, not a gap.

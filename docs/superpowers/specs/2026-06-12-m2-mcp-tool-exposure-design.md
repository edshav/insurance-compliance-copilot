# MCP tool exposure — design

**Status:** design recorded, pre-implementation (the scoping + architecture choices
below were approved this session; the SDK-availability fork was resolved against the
published packages — see "SDK verification" — and the domain-contract boundary was
added on review)
**Date:** 2026-06-12
**Roadmap slice:** M2 → "MCP tool exposure" ([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D4 (single tool-calling agent; multi-_protocol_, MCP is the one
standardized protocol), D6 (tools/data exposed via **MCP**; HITL is the default — a
change-proposing action lands as a diff a human must accept/reject), D8 (domain folders
and the import boundary; "MCP tools are exposed at an HTTP endpoint (a TanStack Start
server route) and consumed provider-routed … remotely reachable"; graduate-to-workspaces
trigger #1 = "the MCP server must run as a standalone process consumed by something other
than the web app"), D9 (provider-routed MCP under TanStack AI — `mcpTool({ server_url })`;
pin exact versions, keep the agent-UI layer thin), D10 (Workers; fresh isolate per
request; no in-process state), D11 (the cheap path needs no provider-routed MCP;
provider-routed MCP is the Gemini full-loop only), D23 ("the MCP slice reuses the same
assembly"; thick server view-model; `env.AI` binding adapters behind the `AiRunner`
seam), D24 (HITL diff surface — server-grounded propose, stateless decide; the no-auth
demo-tier caveat), D25 (audit trail).

## Context & scope

M2's first four slices landed the centerpiece loop end-to-end over plain HTTP routes:
`POST /api/answer` (gate-aware pipeline → `AnswerCardPayload`), `POST /api/propose`
(server-grounded diff → `DiffCardPayload`), `POST /api/decide` (before-state-checked
write + audit), `GET /api/audit` (per-row trail). This slice adds the **second protocol
surface D6 always specified**: the copilot's read + propose capabilities exposed as
**MCP tools** at one remotely-reachable HTTP endpoint, so an external MCP client (MCP
Inspector / Claude Desktop now; the Gemini full-loop's `mcpTool({ server_url })` in M3)
can drive the loop. It is a _new protocol projection over logic that already exists_,
not new business logic — D23 pre-committed it ("the MCP slice reuses the same
assembly").

**In scope:** a `POST /api/mcp` Streamable-HTTP endpoint (stateless, fetch-native); four
read + propose tools (`ask_compliance_question`, `get_compliance_register`,
`propose_clause_fix`, `get_audit_trail`); extraction of the per-route orchestration into
shared server-only **service functions** (`src/server/`) consumed by both the routes and
the MCP tools; a **domain-contract boundary** (`AnswerResult` / `ProposalResult`) so the
protocol surface depends on domain types, never the card view-models; protocol-layer
tests via the SDK's in-memory client; the D26 decision record + README/CLAUDE updates.

**Out of scope (deferred, not omitted):**

- **No `decide` (write) tool.** The accept/reject write stays a human action in the
  workbench — see locked decision 2. HITL is structural here, not annotation.
- **No auth.** The endpoint inherits D24's demo-tier caveat: remotely reachable,
  unauthenticated. Bearer-token / `mcpTool` headers are M3 hardening.
- **Reads are tools, not MCP _resources_.** Provider-routed `mcpTool` is tool-centric;
  exposing the register _also_ as an MCP resource is an additive (locked decision 5).
- **No `outputSchema` on tools** (M2). Each tool returns a text summary + a TS-typed
  `structuredContent`; declaring zod output schemas is additive once the shapes stabilize.
- **No sessions / server-initiated notifications.** Stateless request/response only —
  matches Workers isolates (locked decision 1).
- **The provider-routed consumer** (Gemini full-loop `mcpTool({ server_url })`, D9/D11)
  is M3. This slice ships and verifies the _server_; an MCP-Inspector smoke is the proof.
- **Cosmetic rename** of the `Card*` constituent types to neutral domain names —
  optional polish, not required for the decoupling (locked decision 3).

## SDK verification (resolves the implementation fork against published packages)

The approved approach — "official SDK + WebStandard transport" — looked at first to
require either the **v2 alpha** scoped packages (`@modelcontextprotocol/server@2.0.0-alpha.2`,
the only place the docs showed `WebStandardStreamableHTTPServerTransport`) or the **v1
stable** monolith's _Node-`http`-based_ transport (a `workerd` shim risk the project
forbids — cf. D17 rejecting CopilotKit over an open `workerd` defect). Inspecting the
published tarballs resolved it cleanly:

- **`@modelcontextprotocol/sdk@1.29.0` (latest stable) ships the fetch-native transport.**
  `dist/esm/server/webStandardStreamableHttp.js` exports
  `WebStandardStreamableHTTPServerTransport` (`transport.handleRequest(request) → Response`,
  no Node `http`), alongside `server/mcp.js` (`McpServer`), `client/index.js`, and
  `inMemory.js` (`InMemoryTransport.createLinkedPair()` for tests). The `./*` wildcard in
  the package `exports` makes all of these importable as deep subpaths.
- **zod 4 is supported on stable.** v1.29.0 declares `zod: "^3.25 || ^4.0"`; the project's
  `zod@4.4.3` satisfies it. (The SDK's quickstart imports `zod/v4` — the same lib.)
- **The SDK is Cloudflare-Workers-aware.** It ships `validation/cfworker-provider.js` — a
  `@cfworker/json-schema`-based validation provider for `workerd`, where ajv's
  `eval`/`new Function` path is blocked. This is the **make-or-break build verification**
  (see Testing → Workers-fitness): if `McpServer`'s default schema validation breaks on
  `workerd`, register the cfworker provider.

**Net:** one stable, exact-pinned dependency — `@modelcontextprotocol/sdk@1.29.0` — gives
the fetch-native transport, the `McpServer` protocol logic, zod-4 compatibility, the
in-memory client for tests, **and** a Workers validation path. No alpha, no Node shim, no
Durable Object. The v2 alpha is not used.

## Approved scope choices (this session)

1. **Tool surface = read + propose, no write** (AskUserQuestion). The MCP surface
   _produces_ the diff; a human _commits_ it in the workbench. Rejected: a full-loop
   surface incl. an annotated `decide` write tool (weakens the "nothing written without
   explicit human accept" guarantee to mere MCP tool-call approval); a minimal ask-only
   surface (omits the agent-native propose action, the workbench centerpiece).
2. **Server impl = official SDK + WebStandard transport** (AskUserQuestion), realized on
   stable v1.29.0 per the verification above. Rejected: hand-rolled JSON-RPC (carries
   protocol-correctness risk against real clients for no dependency saving now that the
   SDK is one stable package); Cloudflare `McpAgent` (requires a Durable Object the
   project has deliberately avoided).
3. **Service extraction = full** (user). The shared orchestration moves into `src/server/`
   and the existing routes are refactored onto it — not left duplicated. Rejected: the
   minimal-blast-radius variant (routes untouched, MCP re-composes from `#/retrieval` +
   `#/workbench` with a shared `buildAdapters` helper) — it leaves the env→adapters→pool
   dance copied across surfaces.
4. **Shared-services folder = `src/server/`** (user).
5. **MCP returns domain contracts, never card DTOs** (user refinement). `AnswerResult` /
   `ProposalResult` are the protocol-neutral domain contracts; the route projects them to
   the card payloads, the MCP tool projects them to tool content — so the protocol is not
   "hostage to the structure of the card" (locked decision 3).

## Locked decisions (this session)

1. **Stateless, fetch-native, per-request — no Durable Object, no new binding.** A fresh
   `McpServer` + `WebStandardStreamableHTTPServerTransport` (default options = no session
   id, no SSE held open) is built per request; `server.connect(transport)` then
   `transport.handleRequest(request)` returns a single-JSON-response `Response`. This
   matches Workers' fresh-isolate-per-request model exactly (D10) and reuses the existing
   `env.AI` + `env.HYPERDRIVE` bindings — `wrangler.jsonc` is unchanged. Rejected: the
   stateful/session transport (no in-process state to keep across isolates) and the
   Durable-Object `McpAgent` (a stateful primitive bought for nothing here).

2. **No write tool — the HITL boundary is structural.** The four tools are read + propose
   only; `/api/decide` is **not** exposed via MCP. D6's hard constraint — "a
   change-proposing action … requires explicit accept/reject before anything is written"
   — is enforced by the _absence_ of a write tool, not by an annotation the client may or
   may not honor. The MCP surface drafts the diff (writes nothing — `propose` only reads
   law + register and runs the model); a human accepts it in the workbench, where the
   D24 before-state-checked write lives. This also sidesteps D24's self-accept caveat for
   the agent path entirely (an agent _cannot_ reach the write).

3. **Domain contracts (`AnswerResult` / `ProposalResult`); the card payloads are
   projections.** The pipeline already returns `AgenticResult`; the assembly adds the
   compliance **impact** (the citation↔register join — domain logic, not UI). That
   "answer + the register clauses it touches" unit is named `AnswerResult` (domain) and
   is what `runAnswer` returns and the MCP tool serializes. The route projects it to
   `AnswerCardPayload`. For M2 the answer projection is the identity (the card has no
   UI-only fields), so `AnswerCardPayload` is declared `= AnswerResult` — a documented
   seam that splits into `AnswerResult & { …ui }` the moment the card needs UI-only
   state; **MCP imports `AnswerResult`, never `AnswerCardPayload`.** On the **propose**
   side the projection does real work today: `ProposalResult` is `DiffCardPayload` _minus_
   `textDiff` (the word-level `DiffSegment[]` is pure card chrome), and `toDiffCard`
   re-adds it — so the seam is already load-bearing there. `get_compliance_register` /
   `get_audit_trail` return pure `#/artifact` types (`ComplianceRegister`, `AuditRecord`)
   — already domain, nothing to decouple. Rejected: returning the card view-models from
   MCP (the coupling this avoids); a deep rename of the `Card*` constituent field types
   (`CardPassage` → `EvidencePassage`, …) — optional polish, deferred to bound churn.

4. **Full service extraction into `src/server/`; `serviceEnv` centralizes the env reads;
   `decide` stays unextracted.** Each route inlines the same dance (build fake-or-binding
   adapters from `env` → `createPool` → run pipeline → assemble → `pool.end()`). It is
   extracted once into four service functions returning **discriminated outcomes**;
   `/api/answer`, `/api/propose`, `/api/audit` are refactored onto them (the routes shrink
   to parse-input → call service → map outcome to HTTP). `serviceEnv(env)` folds the
   repeated `env.AI as unknown as AiRunner` cast + `FAKE_AI` + `HYPERDRIVE.connectionString`
   reads into one place. `/api/decide` is **not** extracted — it is not MCP-shared (no
   write tool) and already delegates to the store's `recordDecision`, so there is no
   duplication to remove. `readRegister` is the one service with no existing route (the
   card gets register data via `/api/answer`'s impact view); it exists for the MCP
   `get_compliance_register` tool.

5. **Reads are tools, not resources; every tool returns text + structuredContent; input
   zod schemas, no outputSchema (M2).** Provider-routed `mcpTool` and most clients
   exercise _tools_, not resources, and the agent must _act_ on the register (to discover
   a conflict `rowId` to propose against) — so reads are tools. Each tool returns a
   human/agent-readable `content: [{ type:'text', … }]` **and** `structuredContent` (the
   domain object), so content-only clients still work and structured-aware clients get
   the typed payload. Tool **inputs** are zod schemas (validation + the agent sees the
   param shape). Tool **outputs** carry no declared `outputSchema` for M2 — the TS types
   are the contract; a zod output schema is additive once the shapes settle. Rejected:
   resources-for-reads (less universally consumed; the agent needs to act, not just read);
   output schemas now (duplicate the large nested shapes as zod, drift risk).

6. **Domain / request-state errors → `isError` tool results; operational errors → throw.**
   A tool maps the service's `ok:false` outcomes (`not_found`, `not_conflict`,
   `law_unindexed`, register `not_found`) to `{ isError: true, content:[{type:'text',
text: message}] }` — an actionable result the agent can read and react to, mirroring the
   routes' actionable 4xx. A `no_proposal` is **not** an error — it is a first-class
   structured result (the propose analog of refusal), like the route's 200. Operational
   failures (pg down, AI binding error, unseeded register) **throw**; the SDK maps the
   throw to a JSON-RPC error, and the route maps it to a generic 500 — parity with the
   existing `/api/*` "log the real error, return a safe generic message" rule.

7. **One stable exact-pinned dependency; protocol-layer tests via the same package's
   in-memory client; the MCP server takes its services injected.** `buildMcpServer(services)`
   receives the four service functions as a parameter, so tests connect an in-memory
   client to `buildMcpServer(fakeServices)` and assert `listTools` / `callTool` behavior
   with **no pg, no HTTP, no `env`**. The route builds the real `services` (closures over
   `serviceEnv(env)`) and passes them in. `@modelcontextprotocol/sdk@1.29.0` is the only
   new dependency (server + client + inMemory in one package), exact-pinned per D9.

## Module layout

```
src/server/                            # NEW domain folder — worker-only application services
  env.ts                               # ServiceEnv + serviceEnv(env): the AiRunner cast + FAKE_AI + connectionString, once
  adapters.ts                          # buildPipelineAdapters / buildProposer (fake-or-binding, from ServiceEnv)
  answer.ts                            # runAnswer(cfg, question): Promise<AnswerResult>          (shared: /api/answer + MCP)
  propose.ts                           # proposeForRow(cfg, target): Promise<ProposeOutcome>      (shared: /api/propose + MCP)
  register.ts                          # readRegister(cfg, artifactId): Promise<RegisterOutcome>  (MCP-only)
  audit.ts                             # readAudit(cfg, target): Promise<AuditRecord[]>           (shared: /api/audit + MCP)
  *.test.ts                            # service tests (testcontainers + fake adapters)
  index.ts                             # public surface (#/server)

src/mcp/                               # NEW domain folder — the MCP protocol surface
  server.ts                            # buildMcpServer(services): McpServer — the 4 registerTool() calls + text summaries
  services.ts                          # McpServices type (the injected seam)
  summarize.ts                         # AnswerResult/ProposalResult → concise text content blocks
  server.test.ts                       # in-memory client ↔ buildMcpServer(fakeServices): listTools, callTool, errors
  index.ts                             # public surface (#/mcp) — buildMcpServer, McpServices

src/workbench/
  types.ts                             # += AnswerResult, ProposalResult; AnswerCardPayload = AnswerResult; DiffCardPayload = proposed ProposalResult + textDiff
  assemble.ts                          # assemblePayload → buildAnswerResult(question, AgenticResult, register): AnswerResult
  assemble-diff.ts                     # assembleDiffPayload → buildProposalResult(...) : ProposalResult  +  toDiffCard(ProposalResult): ProposeResponse
  index.ts                             # += AnswerResult, ProposalResult, buildAnswerResult, buildProposalResult, toDiffCard
  assemble.test.ts / assemble-diff.test.ts  # updated for the split

src/routes/api/
  mcp.ts                               # NEW: POST/GET/DELETE → WebStandard transport over buildMcpServer(real services)
  answer.ts                            # refactor: serviceEnv → runAnswer → (AnswerCardPayload = AnswerResult) → 200
  propose.ts                           # refactor: serviceEnv → proposeForRow → toDiffCard / 404·422 / 500
  audit.ts                             # refactor: serviceEnv → readAudit
  decide.ts                            # unchanged (not MCP-shared)

package.json                           # imports += "#/server", "#/mcp"; deps += @modelcontextprotocol/sdk@1.29.0
.oxlintrc.json                         # D8 boundary regex += server|mcp
```

`#/server` and `#/mcp` are **worker-only at runtime** (pg via `#/retrieval`, and the MCP
SDK) — both are **dynamically imported inside the route handlers**, exactly as
`/api/answer` already does for `cloudflare:workers` + `#/retrieval` (a top-level import
that fails to evaluate in the bundled worker would kill the route before any try/catch).
`#/workbench` stays client-bundle-safe: the new `AnswerResult`/`ProposalResult` are pure
types reusing the existing `Card*`/`Impact*`/`ClauseDiff` shapes (type-only `#/retrieval`
imports), and `buildAnswerResult`/`buildProposalResult`/`toDiffCard` are pure functions.

## Data contracts

```ts
// #/workbench — the protocol-neutral DOMAIN answer contract. MCP serializes this; the
// route projects it to the card. For M2 the answer projection is the identity, so the
// card payload IS the domain result (the seam below). Shape == today's AnswerCardPayload.
type AnswerResult =
  | {
      kind: 'answered'
      question: string
      answer: string
      claims: CardClaim[]
      passages: CardPassage[] // the evidence set the generator actually saw
      impact: ImpactRow[] // register clauses the cited law touches (conflicts first)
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

// The card view-model is, for M2, the domain result verbatim. Documented seam: when the
// card needs UI-only fields this becomes `AnswerResult & { …ui }`, filled by a toAnswerCard
// projection introduced at the route then. MCP NEVER imports this alias.
type AnswerCardPayload = AnswerResult

// #/workbench — the protocol-neutral DOMAIN proposal contract = DiffCardPayload MINUS the
// UI word-diff. MCP serializes this.
type ProposalResult =
  | {
      kind: 'proposed'
      clauseRef: string
      diff: ClauseDiff // before/after (clause text + status) + citations + rationale
      citations: LawCitation[] // deduped controlling-law source links
      lawPassages: CardPassage[]
    } // the law text the proposer was grounded in
  | { kind: 'no_proposal'; reason: 'unchanged' | 'invalid' }

// The diff card = the proposed proposal + the word-level diff the card renders.
type DiffCardPayload = Extract<ProposalResult, { kind: 'proposed' }> & {
  textDiff: DiffSegment[]
}
type ProposeResponse =
  | DiffCardPayload
  | { kind: 'no_proposal'; reason: 'unchanged' | 'invalid' }
```

```ts
// #/server — worker-only application services. ServiceEnv centralizes the env reads;
// .ai is consumed only when .fake is false.
type ServiceEnv = { ai: AiRunner; connectionString: string; fake: boolean }
function serviceEnv(env: Env): ServiceEnv

function runAnswer(cfg: ServiceEnv, question: string): Promise<AnswerResult> // throws on unseeded register / operational

type ProposeOutcome =
  | { ok: true; result: ProposalResult } // proposed | no_proposal
  | {
      ok: false
      code: 'not_found' | 'not_conflict' | 'law_unindexed'
      message: string
    }
function proposeForRow(
  cfg: ServiceEnv,
  t: { artifactId: string; rowId: string },
): Promise<ProposeOutcome>

type RegisterOutcome =
  | { ok: true; register: ComplianceRegister }
  | { ok: false; code: 'not_found'; message: string }
function readRegister(
  cfg: ServiceEnv,
  artifactId: string,
): Promise<RegisterOutcome>

function readAudit(
  cfg: ServiceEnv,
  t: { artifactId: string; rowId: string },
): Promise<AuditRecord[]> // empty = valid
```

```ts
// #/mcp — the injected service seam (so the protocol layer tests without env/pg/HTTP).
type McpServices = {
  ask(question: string): Promise<AnswerResult>
  register(artifactId: string): Promise<RegisterOutcome>
  propose(t: { artifactId: string; rowId: string }): Promise<ProposeOutcome>
  audit(t: { artifactId: string; rowId: string }): Promise<AuditRecord[]>
}
function buildMcpServer(services: McpServices): McpServer
```

## The MCP tools

`McpServer({ name: 'insurance-compliance-copilot', version: <pkg version> })`, four
`registerTool` calls. Descriptions are written for the agent (they are what it reads to
decide when to call). Every handler returns `{ content:[{type:'text', …}],
structuredContent }`; request-state failures return `{ isError:true, content:[…] }`.

| Tool                      | `inputSchema` (zod)                                                                        | Calls               | `structuredContent`          | text summary                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------ | ------------------- | ---------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ask_compliance_question` | `{ question: z.string().min(1).max(500) }`                                                 | `services.ask`      | `AnswerResult`               | the grounded answer + cited `§`s, or `REFUSED: <reason>`                                                   |
| `get_compliance_register` | `{ artifactId: z.string().optional() }` (defaults to the seeded `acmeRegister.artifactId`) | `services.register` | `ComplianceRegister` (`ok`)  | each row: `clauseRef · status · controllingCitations` — incl. which are `conflict` (the `propose` targets) |
| `propose_clause_fix`      | `{ artifactId: z.string().min(1), rowId: z.string().min(1) }`                              | `services.propose`  | `ProposalResult` (`ok`)      | before → after clause text + rationale + grounded `§`s, or `no proposal: <reason>`                         |
| `get_audit_trail`         | `{ artifactId: z.string().min(1), rowId: z.string().min(1) }`                              | `services.audit`    | `{ records: AuditRecord[] }` | newest-first `accepted/rejected · date · before→after` lines                                               |

Error mapping (locked decision 6): `propose` → `not_found`/`not_conflict`/`law_unindexed`
and `register` → `not_found` become `isError` tool results with the same actionable
messages the routes use; `no_proposal` is a normal structured result; thrown
operational/unseeded errors become JSON-RPC errors.

### The route — `src/routes/api/mcp.ts`

```ts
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
    ask: (q) => runAnswer(cfg, q),
    register: (id) => readRegister(cfg, id),
    propose: (t) => proposeForRow(cfg, t),
    audit: (t) => readAudit(cfg, t),
  })
  const transport = new WebStandardStreamableHTTPServerTransport() // stateless: no options
  await server.connect(transport)
  return transport.handleRequest(request) // → Response (single JSON-RPC response)
}
```

The SDK is **dynamically imported inside the handler** (the worker-only discipline) so no
SDK top-level evaluation enters the route-tree module graph. `GET`/`DELETE` are delegated
to `handleRequest` as well (the transport returns the protocol-appropriate response —
e.g. 405 for a method it doesn't serve in stateless mode); the exact method set is
confirmed at build (the SDK's Hono example wires `app.all`).

## Routes refactored onto the services

All three keep the established `/api/answer` shape (worker-only deps dynamically imported;
manual input validation, no schema dep in the route tree; specific actionable 4xx;
generic 500 with the real error `console.error`-logged):

- **`/api/answer`** — `const cfg = serviceEnv(env); const result = await runAnswer(cfg, question)` →
  `Response.json(result)` (`AnswerCardPayload === AnswerResult` for M2). The adapter +
  pool dance moves into `runAnswer`.
- **`/api/propose`** — `proposeForRow(cfg, target)` → `ok:false` `not_found`→404 /
  `not_conflict`→422 / `law_unindexed`→422; `ok:true` → `Response.json(toDiffCard(result))`
  (200, incl. `no_proposal`).
- **`/api/audit`** — `readAudit(cfg, target)` → `Response.json({ records })`.
- **`/api/decide`** — unchanged.

The client-facing JSON of all three is **byte-identical** to today (the React card and
the audit panel are untouched).

## Testing (TDD; `pnpm test` / `pnpm check`)

- **`src/mcp/server.test.ts` (no pg, no HTTP, no env)** — `InMemoryTransport.createLinkedPair()`
  links an SDK `Client` to `buildMcpServer(fakeServices)`. Assert: `listTools()` returns
  exactly the four tools with the expected names + input schemas; `callTool('ask_compliance_question',
{ question })` returns a text block + `structuredContent` deep-equal to the fake
  `AnswerResult`; a refused fake renders the `REFUSED:` summary; `propose_clause_fix`
  over a `not_conflict` fake outcome returns `isError:true` with the actionable message;
  `no_proposal` returns a non-error structured result; missing/oversized `question` is
  rejected by the input schema; `get_compliance_register` with no `artifactId` defaults to
  the seeded id. `fakeServices` are plain async stubs returning fixture `AnswerResult` /
  `ProposeOutcome` / `RegisterOutcome` / `AuditRecord[]`.
- **`src/server/*.test.ts` (testcontainers + fake adapters, the D22 pattern)** — over a
  migrated + seeded ephemeral `pgvector` store with `fake: true`: `runAnswer` returns an
  `answered` `AnswerResult` whose `impact` includes the seeded conflict row; `proposeForRow`
  yields `proposed` for a conflict row and `not_found` / `not_conflict` / `law_unindexed`
  for the respective states; `readRegister` returns the register and `not_found` for an
  unknown id; `readAudit` is empty for an undecided row and newest-first after a decision.
- **`src/workbench/assemble*.test.ts` (pure, updated for the split)** — `buildAnswerResult`
  returns the domain result with `impact` (the relocated `assemblePayload` assertions);
  `buildProposalResult` enforces the `no_proposal` guards (unchanged / empty / overlong);
  `toDiffCard` adds the `textDiff` to a proposed result and passes `no_proposal` through.
- **Workers-fitness (make-or-break, the plan's first task — before feature code):**
  1. `pnpm add @modelcontextprotocol/sdk@1.29.0` (exact); confirm the four import paths
     resolve (`server/mcp.js`, `server/webStandardStreamableHttp.js`, `client/index.js`,
     `inMemory.js`).
  2. `pnpm run build` — the SSR worker bundle compiles with the SDK (no Node-only
     top-level eval breaks the bundle).
  3. `pnpm dev` (`FAKE_AI=1`, seeded store) smoke: POST a JSON-RPC `initialize`,
     `tools/list`, **and a `tools/call`** (`ask_compliance_question`) to `/api/mcp`. The
     `tools/call` is the load-bearing step — **input validation (the ajv `eval` path
     `workerd` blocks) runs on call, not on list**. If it throws, register the SDK's
     `cfworker` validation provider (`@modelcontextprotocol/sdk/validation/cfworker-provider.js`)
     — shipped for exactly this — and re-run. zod-4 interop (`z.string()` from the
     project's `zod@4.4.3`) is exercised by that same call.
- **Manual** — `pnpm dev` (`FAKE_AI=1`, the local pgvector store seeded) + the MCP
  Inspector (`npx @modelcontextprotocol/inspector`) against `http://localhost:3000/api/mcp`:
  list tools; `ask` a claims-handling question; `get_compliance_register`; `propose_clause_fix`
  on a returned conflict `rowId`; `get_audit_trail`. Routes stay thin → no workerd route
  tests (consistent with `/api/answer` + D24).

## Dependencies & config

- **`@modelcontextprotocol/sdk@1.29.0`** — runtime dep, exact-pinned (D9). Single package:
  `McpServer` + `WebStandardStreamableHTTPServerTransport` (server), `Client` +
  `InMemoryTransport` (tests). zod `^4` compatible; Workers validation via the bundled
  cfworker provider. No separate client/devDep.
- **`package.json` `imports`** — add `"#/server": "./src/server/index.ts"` and
  `"#/mcp": "./src/mcp/index.ts"` (before the `"#/*"` catch-all).
- **`.oxlintrc.json`** — extend the D8 boundary regex to
  `^#/(shared|ingest|retrieval|artifact|workbench|server|mcp|agent|evals|observability)/.+`.
- **`wrangler.jsonc`** — unchanged (reuses `AI` + `HYPERDRIVE`; no new binding, so no
  `cf-types` regen needed for bindings).

## DECISIONS.md / README / CLAUDE.md

- **D26 — MCP tool exposure:** stateless, fetch-native Streamable-HTTP at `POST /api/mcp`
  on the **stable** `@modelcontextprotocol/sdk@1.29.0` `WebStandardStreamableHTTPServerTransport`
  (no alpha, no Node shim, no Durable Object; cfworker validation provider for `workerd`);
  a **read + propose** tool surface (`ask_compliance_question`, `get_compliance_register`,
  `propose_clause_fix`, `get_audit_trail`) with **no write tool** — the HITL boundary is
  structural; the per-route orchestration extracted into `src/server/` services shared by
  routes + MCP; a **domain-contract boundary** (`AnswerResult` / `ProposalResult`) so MCP
  depends on domain types, never the card view-models; reads as tools (not resources) and
  no `outputSchema`, both deferred-additive; no auth (D24 demo-tier caveat); the
  provider-routed Gemini consumer (D9/D11) is M3. Record the verification finding (the
  fetch-native transport ships on stable, resolving the alpha-vs-Node-shim fork) and the
  rejected alternatives (write tool, hand-rolled JSON-RPC, `McpAgent`).
- **README** — tick the "MCP tool exposure" roadmap box; the M2 status line / prose note
  the endpoint + tools; the local-dev section gains the MCP-Inspector smoke (`npx
@modelcontextprotocol/inspector` → `/api/mcp`).
- **CLAUDE.md** — status line (MCP slice landed; M2 complete → M3 next); `POST /api/mcp`
  - `src/server` + `src/mcp` noted in the layout; `@modelcontextprotocol/sdk` noted in the
    stack.

## Risks & mitigations

- **`workerd` schema-validation (ajv eval).** The one real unknown. Mitigation: the SDK
  ships the `cfworker` validation provider for this exact case; the build smoke (Testing →
  Workers-fitness step 3) catches it before any feature code, and the fix is a one-line
  provider registration.
- **`§` (U+00A7) in a streamed response (D17 #6223).** Not applicable — the transport
  returns a single buffered JSON-RPC response, not chunked SSE, so no multi-byte split.
- **SDK bundle on Workers.** The transport is fetch-native and the SDK has a Workers
  validation path, but bundle-fitness is verified at build step 2 before committing.
- **Service-extraction blast radius (3 routes).** Bounded: the routes' external JSON is
  unchanged, the move is guarded by `pnpm check` + the existing component/store tests, and
  the new services add their own coverage. `/api/decide` is untouched.

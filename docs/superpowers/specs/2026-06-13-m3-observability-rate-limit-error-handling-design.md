# OTel → Langfuse tracing, rate limiting, error handling — design

**Status:** design recorded, pre-implementation. The four scoping forks were resolved
with the user this session (hand-instrument real OTel now · Cloudflare native rate-limit
binding · tested offline with OTLP behind config · all three concerns in one slice); the
instrumentation-placement fork (A vs B) and ten refinements below were settled across two
external design-review rounds (round 2 landed "Approved with minor comments"; see "Review
refinements folded in").
**Date:** 2026-06-13
**Roadmap slice:** M3 → "OTel → Langfuse tracing, rate limiting, error handling"
([README roadmap](../../../README.md#roadmap))
**Relevant decisions:** D7 (span-based OpenTelemetry GenAI tracing from day one;
`invoke_agent → chat → execute_tool` hierarchy + dedicated retriever/reranker spans
carrying chunk/score/version; token-usage spans; **pin the semconv version**, set
`OTEL_SEMCONV_STABILITY_OPT_IN`), D8 (domain folders + import-boundary lint rule; modules
import each other's public index, not internals; node-only modules kept out of the public
barrel — the `src/evals` precedent), D9 (emission was to be SDK-provided by TanStack AI's
`otelMiddleware`; "the custom work is the dedicated retriever/reranker spans"), D10
(Cloudflare Workers; fresh isolate per request; no in-process state; `nodejs_compat`), D11
(node-only modules out of the public barrel), D13 (every chunk carries the full citation
path **+ source-doc version** — the data the retriever span records), D14 (tracing backend
→ **Langfuse**, native OTLP GenAI ingestion at `POST /api/public/otel/v1/traces`; honors
`OTEL_SEMCONV_STABILITY_OPT_IN`; doubles as score/dataset store), D24/D26 (the HTTP +
MCP route surface this slice hardens).

## Context & scope

M1 (retrieval) and M2 (workbench + MCP) are complete; M3's eval slices have landed
(error-analysis, golden set, scorers, Promptfoo gate). This slice is the **production
request-path hardening** of Layer 4 (Observability) plus the two operational concerns
that ride alongside it. It is largely _cross-cutting infrastructure over logic that
already exists_ — no new retrieval or workbench business logic.

**The sequencing tension this slice resolves.** D7/D9 planned the span hierarchy as
"largely SDK-provided" — emitted natively by TanStack AI's `otelMiddleware` wrapping
`chat()`. But TanStack AI is **not installed** (it is the _next_ roadmap line, deferred
from M1 in D17), and today the pipeline runs on hand-built Workers-AI binding adapters
over `env.AI.run(...)` — there is no `chat()` to wrap. So this slice **hand-instruments**
the spans with `@opentelemetry/api`. This is consistent with D9, which already carved out
"the custom work is the dedicated retriever/reranker spans"; right now _all_ the spans are
custom, and `otelMiddleware` slots in **around** them when TanStack AI lands (see "Forward
compatibility").

**In scope:**

1. **OTel → Langfuse tracing.** A new `src/observability/` domain folder (with the D8
   import-boundary rule); the worker entry wrapped with `@microlabs/otel-cf-workers`
   `instrument()` via a custom `src/server.ts`; an OTLP exporter to Langfuse built behind
   env config with a **no-op export path when unconfigured**; a hand-instrumented GenAI-semconv
   span tree over the answer/propose pipeline (`invoke_agent` → gate → retriever/reranker/
   generate/verify domain spans) via adapter decorators + three surgical instrumentation
   points in the retrieval orchestration.
2. **Error handling.** Consolidate the copy-pasted per-route `try/catch → console.error →
{error}` into one `withApiRoute` higher-order wrapper + a domain error taxonomy with a
   single code→HTTP-status map; record exceptions on the active span; log the **trace id**
   alongside the real error for `wrangler tail` ↔ Langfuse correlation. **The wire shape
   `{ error: string }` is unchanged** (non-breaking for the workbench + MCP consumers).
3. **Rate limiting.** Cloudflare's native Rate Limiting binding — two limiters (expensive
   AI routes vs. cheap reads) — enforced inside `withApiRoute` via a helper that
   **no-ops when the binding is absent** (local dev / unconfigured).

**Out of scope (deferred, not omitted):**

- **No live Langfuse capture in this session.** OTLP export is wired and unit-tested with
  an in-memory exporter; pointing at a real Langfuse project is a documented deploy-time
  smoke check (creds in Cloudflare secrets, mirroring the secrets-bearing `eval-refresh`
  workflow). The deterministic eval gate stays secret-free and offline.
- **No `otelMiddleware` adoption.** That arrives with the TanStack AI streaming slice (the
  next roadmap line). This slice's spans are forward-compatible with it (see below).
- **No trace-based sampling beyond 100%.** v1 exports every trace (the library's default
  export-all behavior); sampling is deferred until traffic justifies it (see "Sampling").
- **No auth on the routes.** Inherits D24's demo-tier caveat; bearer-token auth is separate
  hardening. Rate limiting is the only abuse control in this slice.
- **No guardrail spans / online eval tier / semantic caching** — explicitly deferred,
  additive layers (D7 deferred table).
- **No DB-query spans for `pg`/Hyperdrive.** The `pg` driver uses `cloudflare:sockets`
  (TCP), not `fetch`, so otel-cf-workers does not auto-instrument it; hand-spanning every
  query is out of scope. The `retrieve` domain span already captures retrieval timing.

## Locked decisions for this slice

1. **Hand-instrument now; `otelMiddleware` is additive later.** Resolved with the user.
   The span tree is built with `@opentelemetry/api`; no dependency on TanStack AI.

2. **`@microlabs/otel-cf-workers` `instrument()` at the worker entry — not a hand-rolled
   provider.** It solves the two Workers-specific problems a manual provider would force us
   to re-solve: (a) **flush via `waitUntil`** after the `Response` (isolates suspend on
   return — unflushed spans are dropped), and (b) an **AsyncLocalStorage-backed context
   manager** (`nodejs_compat`) so `trace.getActiveSpan()` works across `await` boundaries
   without threading a context object through every pipeline function. Swapping the
   exporter later is a config change.

3. **Instrumentation placement = Fork A: `src/retrieval` may import the _tracing API_ (the
   `#/observability` public barrel), treated as a permitted cross-cutting leaf (like a
   logger).** Not "retrieval depends on the observability subsystem" — the barrel is
   `@opentelemetry/api`-only and environment-neutral. **Rationale (decisive, from the
   review):** D7 and `docs/architecture.md` already require "retriever spans carrying chunk
   id / score / version." Those attributes are only available _inside_ retrieval
   orchestration; the decorator-only alternative (Fork B) **cannot honor that locked
   requirement**, so following the project's own architecture predetermines A.

4. **GenAI per-model spans come from adapter decorators wired at the composition root.**
   `TracedEmbedder / TracedReranker / TracedGenerator / TracedLoopReasoner` wrap the
   existing `Embedder/Reranker/Generator/LoopReasoner` seams in `buildPipelineAdapters`
   (`src/server/adapters.ts`). The retrieval adapters themselves stay span-free; the
   decorators implement the same interfaces (type-only `#/retrieval` import) and emit the
   `gen_ai.*` spans. Decorators wrap **both** the fake and binding adapters, so local dev
   also produces traces (no-op export path until Langfuse is configured).

5. **Retriever/reranker/generate spans are permanent _domain_ spans.** When
   `otelMiddleware` lands, its generic `execute_tool(retrieve)` / `chat` spans will nest
   **around** these — not replace them. The SDK spans carry no chunk-ids/scores; the domain
   spans are precisely D9's "custom work." Recorded here so it is not re-litigated as
   "duplicate spans to delete."

6. **Error wire shape `{ error: string }` is preserved.** The existing service **outcome
   unions** (`ProposeOutcome`, `RegisterOutcome`) model _expected request states_ and are
   kept; the consolidation maps their `code`s to HTTP status in **one** place instead of
   each route hand-picking 400/404/409/422. Only _unexpected_ failures throw and hit the
   generic safe-500 path.

### Review refinements folded in

The six points from the external design review, each verified before acceptance:

- **(1) Forward-compat note** → locked decision 5 above (reframed: legitimate layering, not
  redundancy; domain spans stay).
- **(2) Trace id in logs, not the response** → `withApiRoute` logs
  `{ traceId, route, err }`; guarded by `isSpanContextValid()` so the unconfigured no-op
  provider does not log an all-zeros id.
- **(3) Normalized rate-limit key** → a `rateLimitKey(route, ip)` helper returning
  `` `${route}:${ip}` `` (route-first namespace), the single source of truth.
- **(4) Chunk metadata as span _attributes_, not events** → already the design; adds the
  OTel correctness constraint the review omitted: attribute values must be primitives or
  **homogeneous arrays of primitives**, so it is _parallel bounded arrays_
  (`retrieval.chunk_ids: string[]`, `retrieval.scores: double[]`,
  `retrieval.document_versions: string[]`, `retrieval.top_score: double`), capped at top-K.
- **(5) Sampling section** → added (v1 = 100%, deferred).
- **(6) Fork A** → locked decision 3.

A **second review round** ("Approved with minor comments") added four clarifications, all
folded in: **(r2-1)** "no-op exporter" → "no-op **export path**", with the verified
mechanism (otel-cf-workers' `exporter` accepts a `SpanExporter` instance, so a minimal
no-op exporter is the certain path) and the unverified `sampling.headSampler` config key
**unpinned** until impl-time verification; **(r2-2)** the MCP limiter is documented as
**endpoint-scoped, not tool-scoped** (per-tool budgets deferred); **(r2-3)** `activeTraceId()`/
`activeSpanId()` are specified **total — never throw** (they run in the error path), and the
error log gains `spanId`; **(r2-4)** an explicit **span-ownership table** removes the
`invoke_agent` ownership ambiguity and fixes an `assess` double-listing.

## Architecture

### Module layout — `src/observability/`

```text
src/observability/
  index.ts          # public barrel — @opentelemetry/api ONLY (safe: workerd · node CLI · tree-shaken from client)
  span.ts           # withSpan(name, fn) · recordError(span, err) · getTracer() · activeTraceId()/activeSpanId() (total — never throw)
  semconv.ts        # pinned GenAI semconv attribute keys + SEMCONV_VERSION + custom retrieval.* keys
  traced-adapters.ts# TracedEmbedder/Reranker/Generator/LoopReasoner decorators (type-only #/retrieval import)
  instrument.ts     # WORKER-ONLY, *not* in the barrel — resolveTelemetryConfig + re-export of instrument()
  *.test.ts         # InMemorySpanExporter-based span-tree assertions (node, no DB, no network)
```

**The barrel split mirrors the D11 `src/evals` precedent** (node-only loaders kept out of
the public barrel). `index.ts` re-exports only `@opentelemetry/api`-based helpers — safe
everywhere and no-op until a provider is registered. `instrument.ts` is the only module
that touches `@microlabs/otel-cf-workers` + `@opentelemetry/sdk-trace-base`, and the only
module `src/server.ts` imports from observability for setup. The import-boundary lint rule
is extended to cover `src/observability` (public-index imports only) and to forbid anyone
but `src/server.ts` importing `#/observability/instrument`.

**Client-bundle safety:** `@opentelemetry/api` is browser-safe, but it never reaches the
client anyway — the workbench imports `#/retrieval` and the pipeline **type-only**, so the
runtime pipeline (and its `#/observability` import) is tree-shaken out of the client build.

### §1 — Worker entry (`src/server.ts`)

TanStack Start auto-resolves a user `src/server.ts` as the server-entry override (verified
from `@tanstack/start-plugin-core`'s `resolveEntry`: `configuredEntry ?? defaultEntry:
"server"`, resolved from `src/`). It rebuilds the same handler the default entry does and
wraps it:

```ts
import {
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server'
import { instrument } from '@microlabs/otel-cf-workers'
import { resolveTelemetryConfig } from '#/observability/instrument'

const handler = { fetch: createStartHandler(defaultStreamHandler) }
export default instrument(handler, resolveTelemetryConfig)
```

`resolveTelemetryConfig(env, trigger)` (a `ResolveConfigFn`):

- **Configured** (`LANGFUSE_PUBLIC_KEY` + `LANGFUSE_SECRET_KEY` present): exporter
  `{ url: `${LANGFUSE_BASE_URL}/api/public/otel/v1/traces`, headers: { Authorization:
`Basic ${base64(pk:sk)}`, 'x-langfuse-ingestion-version': '4' } }`,
  `service: { name: 'insurance-compliance-copilot' }`. `LANGFUSE_BASE_URL` defaults to
  `https://cloud.langfuse.com`. (Sampling is left at the library default — see §Sampling;
  the exact sampling-config key is not pinned here until verified against the installed lib.)
- **Unconfigured:** a **no-op export path** (spans still created + context propagated for
  local `trace.getActiveSpan()` use, never sent over the wire). **Mechanism — verified
  against the lib:** otel-cf-workers' `exporter` config accepts a `SpanExporter` _instance_
  (its own examples pass `ConsoleSpanExporter`), so the certain path is a minimal no-op
  `SpanExporter` whose `export()` calls back success immediately and `shutdown()` resolves;
  if the lib also exposes a first-class disable flag, prefer that (confirm at impl time).
  This is the `FAKE_AI`-equivalent graceful degradation: `pnpm dev` and the deterministic
  eval gate run with zero telemetry creds.
- Honors `OTEL_SEMCONV_STABILITY_OPT_IN` (D7) — set in `wrangler.jsonc` vars / docs.

**Risk gate (spike first):** confirm `instrument()` as the `src/server.ts` default export
boots under the cloudflare-vite plugin and does not disturb the Hyperdrive TCP-socket / AI
binding paths — a `pnpm dev` smoke + the existing Testcontainers integration test, before
the rest of the span tree is built.

### §2 — The span tree (GenAI semconv)

Root fetch span is provided by `instrument()`. Hand-instrumented children:

```text
fetch                         (root — otel-cf-workers)
└─ invoke_agent               runAnswer        [src/server/answer.ts]      gen_ai.operation.name=invoke_agent
   ├─ classify_complexity     gate             [retrieval/loop/orchestrate] route=cheap|complex, signals[]
   ├─ retrieve                retriever span   [retrieval/retrieve]        retrieval.chunk_ids[], retrieval.scores[],
   │  │                                                                    retrieval.document_versions[], retrieval.top_score, retrieval.k
   │  ├─ embed_query          TracedEmbedder   gen_ai embeddings: gen_ai.request.model, dims, input_count
   │  └─ rerank               TracedReranker   gen_ai rerank: gen_ai.request.model, topN, doc_count
   ├─ plan / assess           TracedLoopReasoner (complex path only) gen_ai: model, iteration
   └─ generate                TracedGenerator  gen_ai chat: gen_ai.request.model, gen_ai.usage.* (when binding returns them)
      └─ verify_claims        verify seam      [retrieval/generate]        claims_in, claims_kept, claims_dropped
```

`/api/propose` → a `propose_clause_fix` span in `proposeForRow`, child `generate`
(TracedGenerator via the `DiffProposer` seam). `/api/mcp` tool calls inherit the same
`invoke_agent`/`propose_clause_fix` spans through the shared services.

**Span ownership (review point 4 — exact, no ambiguity):**

| Span                                                      | Opened by                | File                                   |
| --------------------------------------------------------- | ------------------------ | -------------------------------------- |
| `invoke_agent`                                            | `runAnswer`              | `src/server/answer.ts`                 |
| `propose_clause_fix`                                      | `proposeForRow`          | `src/server/propose.ts`                |
| `classify_complexity`                                     | the complexity gate      | `src/retrieval/loop/orchestrate.ts`    |
| `retrieve` (chunk-metadata attrs)                         | `retrieve`               | `src/retrieval/retrieve/retrieve.ts`   |
| `verify_claims`                                           | the verify seam          | `src/retrieval/generate/generate.ts`   |
| `embed_query` · `rerank` · `plan` · `assess` · `generate` | the `Traced*` decorators | `src/observability/traced-adapters.ts` |

So **`runAnswer` owns `invoke_agent`** — that is the _only_ span it opens — and
**`orchestrate.ts` owns _only_ `classify_complexity`** (the gate). The per-model spans,
**including `plan`/`assess`** (which are `LoopReasoner` method calls), are emitted by the
decorators, **not** by `orchestrate.ts` — this corrects an earlier draft that double-listed
`assess` as both a decorator span and an orchestrate-opened span.

**Instrumentation points** (Fork A — therefore exactly three surgical retrieval imports of
the `#/observability` tracing API):

- `src/retrieval/loop/orchestrate.ts` — opens `classify_complexity` (the gate).
- `src/retrieval/retrieve/retrieve.ts` — opens the `retrieve` domain span, recording chunk
  metadata as attributes **after** the fused hits resolve (hence `withSpan(name, async
(span) => { … span.setAttributes(...) })`, scoped so it auto-ends + records exceptions).
- `src/retrieval/generate/generate.ts` — opens `verify_claims` around the refuse-guard
  verification.

All per-model `gen_ai.*` spans come from the **adapter decorators** (no retrieval import
needed for those); `runAnswer`/`proposeForRow` (in `src/server`, free to import
`#/observability`) open the `invoke_agent`/`propose_clause_fix` parents.

**Attribute discipline (review point 4):** OTel attributes are primitives or homogeneous
primitive arrays. Retrieval metadata is recorded as **parallel bounded arrays** capped at
the top-K hits, never an array of objects. `gen_ai.usage.input_tokens` /
`output_tokens` are set **only when the Workers AI binding response actually carries
usage** — no fabricated cost numbers. `semconv.ts` pins every attribute key + a
`SEMCONV_VERSION` constant so the experimental-semconv churn (D7 caveat) is managed in one
place.

### §3 — Error handling

```text
src/server/
  errors.ts   # ApiErrorKind = validation|not_found|conflict|unprocessable|rate_limited|internal; statusFor(kind); class AppError
  http.ts     # withApiRoute(opts, handler): rate-limit → parse → run → catch; jsonOk / jsonError; the ONE code→status map
  rate-limit.ts (see §4)
```

`withApiRoute(opts, handler)` is a thin HOF wrapping every JSON route. Pipeline per call:

1. **Rate-limit** (§4) — if the configured limiter rejects, return `429` early.
2. **Parse/validate** the request (opts-supplied), returning `400` on malformed input.
3. **Run** the handler, which returns either a success value (→ `jsonOk`) or maps a service
   **outcome union** through `jsonError(outcome.code, outcome.message)` — the single place
   that knows `not_found→404`, `conflict→409`, `unprocessable→422`, etc.
4. **Catch** unexpected throws: log `{ traceId, spanId, route, err }` for `wrangler tail`
   (real error, structured — review point 2; `spanId` is included because a mature trace
   holds dozens of spans and the span id narrows the search faster), call
   `recordError(span, err)` to set span status ERROR + record the exception, and return the
   safe generic `{ error: 'Answering failed. Please try again.' }` `500` (no stack/cred leak
   — current behavior preserved). `traceId`/`spanId` come from `activeTraceId()` /
   `activeSpanId()`, which are **total**: they return `undefined` unless
   `isSpanContextValid()` and **never throw** — they wrap their lookup in try/catch and
   return `undefined` on any failure, because they run in the error path where a throw would
   mask the original error (round-2 review point 3).

Each route handler collapses to its core logic (`runAnswer(serviceEnv(env), question)`),
with the boilerplate centralized. `/api/mcp` keeps the SDK's transport response handling;
it gets rate-limiting + the root trace span but not the JSON error envelope.

### §4 — Rate limiting (Cloudflare native binding)

**`wrangler.jsonc`** — two limiters. `namespace_id` is a non-secret id distinct per
limiter, assigned when the limiter is declared (akin to the existing Hyperdrive config id);
the `limit` values are **starting points, tunable** (same posture as the project's other
deferred tuning knobs):

```jsonc
"ratelimits": [
  { "name": "AI_RATE_LIMITER",  "namespace_id": "1001", "simple": { "limit": 20,  "period": 60 } },
  { "name": "API_RATE_LIMITER", "namespace_id": "1002", "simple": { "limit": 120, "period": 60 } }
]
```

- `AI_RATE_LIMITER` (tight, model-bound) → `/api/answer`, `/api/propose`, `/api/mcp`.
- `API_RATE_LIMITER` (looser, non-AI: cheap reads **and** the `decide` write) →
  `/api/audit`, `/api/retrieve`, `/api/decide`.

**The MCP limiter is endpoint-scoped, not tool-scoped (review point 2).** All four
`/api/mcp` tools (`ask_compliance_question`, `get_compliance_register`,
`propose_clause_fix`, `get_audit_trail`) share `AI_RATE_LIMITER`, because the binding
attaches per HTTP route; the endpoint sits in the tight bucket since it can invoke the
expensive `ask`/`propose` tools. Per-tool budgets (cheap reads vs. expensive propose under
separate limits) are **deferred, not an oversight** — revisit if/when more tools are added.

(There is no `/api/register` route — the register is read via the `get_compliance_register`
MCP tool and inside `/api/answer`'s impact view; `readRegister` is a service, not an HTTP
route.)

**`src/server/rate-limit.ts`** — `enforceRateLimit(limiter, route, ip)`:

- `rateLimitKey(route, ip)` → `` `${route}:${ip}` `` (review point 3); `ip` from
  `CF-Connecting-IP`.
- `const { success } = await limiter.limit({ key })`; on `!success` return the `429`
  `Response` and set a `rate_limit.exceeded=true` attribute on the active span.
- **No-op (allow) when `limiter` is `undefined`** — the binding is absent in `wrangler
dev` local mode and when unconfigured, so local + offline paths pass through.

The limiter binding is read from `env` in the route (where `env` is available) and passed
into `withApiRoute`.

### §5 — Sampling (review point 5)

**v1 exports 100% of traces** by keeping otel-cf-workers' default sampling (export all) —
the spec does **not** pin a sampling-config key shape until it is verified against the
installed lib. Justification: a single-corpus demo with low traffic; full traces make
error-analysis (D5/D14, traces reviewed in Langfuse) complete. **Sampling is deferred until
traffic justifies the cost** — the drop-in point is the library's head/tail sampling config
in `resolveTelemetryConfig`, a config change with no code restructure. Recorded so the "why
100%?" question is pre-answered, matching the project's "deferred = deliberate scope"
discipline.

### Forward compatibility with `otelMiddleware`

When the TanStack AI slice lands, `chat()` is wrapped by `otelMiddleware`, which emits
`invoke_agent → chat → execute_tool`. Our spans **compose under it**: the SDK's
`execute_tool(retrieve)` will become the parent of our domain `retrieve` span (generic
tool-call boundary wrapping the domain implementation — correct layering). At that point
the hand-opened `invoke_agent` in `runAnswer` is reconciled (the SDK owns `invoke_agent`;
our retriever/reranker/generate domain spans remain — locked decision 5). No span is
deleted; the change is removing one now-duplicated parent open, a localized edit.

## Dependencies

Exact-pinned (D9 — no `^`/`latest`):

- `@microlabs/otel-cf-workers`
- `@opentelemetry/api`
- `@opentelemetry/sdk-trace-base` (the `InMemorySpanExporter` for tests; types; likely an
  otel-cf-workers peer dep) — plus whatever else otel-cf-workers peer-requires.

Run a fresh `rm -rf node_modules && pnpm install --frozen-lockfile` and, if any dep ships
native build scripts, declare each in `pnpm-workspace.yaml` `allowBuilds` (the pnpm-v11
`ERR_PNPM_IGNORED_BUILDS` trap). OTel packages are pure JS, so likely none — verify, don't
assume.

## Testing (offline, deterministic — the "done" bar)

- **Span-tree tests** (`src/observability/*.test.ts`, node, no DB/network): register a
  `BasicTracerProvider` + `InMemorySpanExporter`, run the `Traced*` decorators over fake
  adapters, assert span names + GenAI attributes + parent/child nesting + that a thrown
  adapter error is recorded on the span with status ERROR.
- **End-to-end span assertion**: the existing Testcontainers `services.test.ts` gains an
  assertion that `runAnswer` over fake adapters emits the `invoke_agent` → `retrieve`/
  `generate` tree with the chunk-metadata attributes populated.
- **Error-mapping tests** (`http.test.ts` / `errors.test.ts`): each `ApiErrorKind` →
  expected status + `{error}` envelope; an unexpected throw → safe `500` + recorded span
  error + `traceId` in the log.
- **Rate-limit tests** (`rate-limit.test.ts`): fake limiter → `success` passes,
  `!success` → `429` + span attribute, `undefined` → pass-through; `rateLimitKey` shape.
- **Telemetry-config tests** (`instrument.test.ts`): configured → exporter url + Basic
  header + ingestion-version header; unconfigured → no-op export path (a no-op
  `SpanExporter` whose `export()` resolves success and records nothing).

`pnpm check` stays green, secret-free, and offline; the Promptfoo eval gate is untouched.

## Docs & decision updates

- **`DECISIONS.md`** — a new dated entry under the D7/D9/D14 lineage recording: hand-
  instrument-now / `otelMiddleware`-additive-later reconciliation; the otel-cf-workers
  choice + the Workers flush/ALS rationale; the barrel split; Fork A + the locked-decision
  framing; Langfuse OTLP wiring; CF native rate-limit; the `{error}`-preserving error
  contract; sampling = 100% deferred.
- **`docs/observability.md`** (new, short) — the span catalog, the env config
  (`LANGFUSE_*`, `OTEL_SEMCONV_STABILITY_OPT_IN`), and the deploy-time live-capture smoke.
- **README** roadmap line + **CLAUDE.md** status line + **`docs/architecture.md`** Layer 4
  note (hand-instrumented now, `otelMiddleware` additive).
- `pnpm run cf-types` after the `wrangler.jsonc` binding edit.

## File inventory

**New:** `src/server.ts` (worker entry) · `src/observability/{index,span,semconv,
traced-adapters,instrument}.ts` + tests · `src/server/{errors,http,rate-limit}.ts` + tests
· `docs/observability.md`.
**Edited:** `src/server/adapters.ts` (wrap with `Traced*`) · `src/server/answer.ts` +
`propose.ts` (`invoke_agent` / `propose_clause_fix` spans) · `src/retrieval/loop/
orchestrate.ts`, `retrieve/retrieve.ts`, `generate/generate.ts` (3 domain-span points) ·
`src/routes/api/*.ts` (adopt `withApiRoute` + rate-limit) · `wrangler.jsonc` (ratelimits +
semconv var) · `.oxlintrc.json` (import-boundary for `src/observability`) ·
`pnpm-workspace.yaml` (allowBuilds, if needed) · `DECISIONS.md` · `README.md` ·
`CLAUDE.md` · `docs/architecture.md` · `package.json` (deps).

## Risks

1. **`instrument()` ⊕ cloudflare-vite ⊕ TanStack server-entry** — the linchpin; spike it
   first (boot smoke + integration test) before building the tree.
2. **otel-cf-workers global-`fetch` patching vs. AI binding / Hyperdrive sockets** — widely
   used with these bindings, but verified in the same spike.
3. **Workers AI binding token-usage availability** — if the binding omits usage,
   `gen_ai.usage.*` is simply absent (honest), not faked.
4. **Rate-limit binding local behavior** — absent in `wrangler dev`; the `undefined` no-op
   path is the mitigation and is unit-tested.

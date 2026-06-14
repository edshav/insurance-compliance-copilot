# Observability, rate limiting & error handling

Layer 4 of the [architecture](architecture.md). The answer/propose request path is hand-instrumented with span-based OpenTelemetry GenAI tracing, exported to **Langfuse** over OTLP; the routes are wrapped by one error contract and Cloudflare's native rate limiter. Rationale and the forks resolved: [DECISIONS.md](../DECISIONS.md) D27 (design spec: [2026-06-13-m3-observability-rate-limit-error-handling-design.md](superpowers/specs/2026-06-13-m3-observability-rate-limit-error-handling-design.md)).

## Wiring — how the instrumented worker ships

The Worker server entry is **[`src/observability/worker-entry.ts`](../src/observability/worker-entry.ts)**, which rebuilds TanStack Start's default handler and wraps it with [`@microlabs/otel-cf-workers`](https://github.com/evanderkoogh/otel-cf-workers) `instrument()`. That entry ships because **[`wrangler.jsonc`](../wrangler.jsonc)'s `main` points at it** — _not_ via the `tanstackStart({ server: { entry } })` plugin option, which is a silent no-op on this `@cloudflare/vite-plugin` + TanStack Start stack (the cloudflare plugin resolves the Worker entry from `main`). Verified by inspecting the built bundle: `dist/server/index.js` contains the `instrument(...)` wrapper around the entry. The entry lives under `src/observability/` (rather than `src/server.ts`) to avoid colliding with the `#/server` domain alias.

`instrument()` supplies the three things a hand-rolled provider would have to re-solve on Workers: the **root `fetch` span**, **`waitUntil`-based flush** after the `Response` (isolates suspend on return — unflushed spans are otherwise dropped), and an **AsyncLocalStorage** context manager (`nodejs_compat`) so `trace.getActiveSpan()` works across `await` boundaries.

## Span catalog

The hand-instrumented children nest under the otel-cf-workers root `fetch` span. `invoke_agent` is the answer-path root; `propose_clause_fix` is a separate root (the `/api/propose` path). `/api/mcp` tool calls inherit these spans through the shared `#/server` services.

The user-facing step events streamed by `POST /api/answer/stream` (D28) and the OTel spans are two views of the same pipeline milestones — the dependency is one-way: spans are the observability source of truth; step events are a user-facing projection emitted _inside_ span scopes, never instrumentation primitives. A step event going missing does not affect span fidelity.

```text
fetch                         (root — otel-cf-workers)
├─ invoke_agent               (answer path)
│  ├─ classify_complexity     complexity gate
│  ├─ retrieve                retriever domain span (chunk metadata)
│  │  ├─ embed_query          TracedEmbedder
│  │  └─ rerank               TracedReranker
│  ├─ plan / assess           TracedLoopReasoner (complex path only)
│  └─ generate                TracedGenerator
│     └─ verify_claims        refuse-guard verification
└─ propose_clause_fix         (propose path)
   └─ propose_diff            TracedDiffProposer (the DiffProposer LLM seam)
```

### Span ownership

| Span                             | Emitted in                                                                                                                                                              | Key attributes                                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `invoke_agent`                   | [`src/server/answer.ts`](../src/server/answer.ts)                                                                                                                       | `gen_ai.operation.name=invoke_agent`, `answer.kind`, `answer.route`                                                                                                                                   |
| `propose_clause_fix`             | [`src/server/propose.ts`](../src/server/propose.ts)                                                                                                                     | `propose.outcome` (`ok` or the failure code)                                                                                                                                                          |
| `propose_diff`                   | [`traced-adapters.ts`](../src/observability/traced-adapters.ts) `TracedDiffProposer` (wired at [`src/server/adapters.ts`](../src/server/adapters.ts)'s `buildProposer`) | `gen_ai.operation.name=chat`, `gen_ai.request.model`, `gen_ai.request.passage_count`                                                                                                                  |
| `classify_complexity`            | [`src/retrieval/loop/orchestrate.ts`](../src/retrieval/loop/orchestrate.ts)                                                                                             | `retrieval.route` (`cheap`/`complex`), `retrieval.signals[]`                                                                                                                                          |
| `retrieve`                       | [`src/retrieval/retrieve/retrieve.ts`](../src/retrieval/retrieve/retrieve.ts)                                                                                           | `retrieval.chunk_ids[]`, `retrieval.scores[]`, `retrieval.document_versions[]`, `retrieval.top_score`, `retrieval.k`                                                                                  |
| `verify_claims`                  | [`src/retrieval/generate/generate.ts`](../src/retrieval/generate/generate.ts)                                                                                           | `verify.claims_in`, `verify.claims_kept`, `verify.claims_dropped`                                                                                                                                     |
| `embed_query` / `embed_document` | [`traced-adapters.ts`](../src/observability/traced-adapters.ts) `TracedEmbedder`                                                                                        | `gen_ai.operation.name=embeddings`, `gen_ai.request.model`, `gen_ai.request.input_count`. On a served request only `embed_query` fires; `embed_document` is index-time only (offline `index:corpus`). |
| `rerank`                         | `TracedReranker`                                                                                                                                                        | `gen_ai.operation.name=rerank`, `gen_ai.request.model`, `rerank.document_count`, `rerank.top_n`, `rerank.result_count`                                                                                |
| `generate`                       | `TracedGenerator`                                                                                                                                                       | `gen_ai.operation.name=chat`, `gen_ai.request.model`, `gen_ai.request.passage_count`, `gen_ai.response.refused`                                                                                       |
| `plan` / `assess`                | `TracedLoopReasoner`                                                                                                                                                    | `gen_ai.operation.name=chat`, `gen_ai.request.model`, `loop.planned_queries` / `loop.passage_count` · `loop.sufficient` · `loop.followups`                                                            |

Attribute keys are centralized in **[`src/observability/semconv.ts`](../src/observability/semconv.ts)** (`GEN_AI`, `OP`, `RERANK`, `LOOP`, `RETRIEVAL`) with a pinned `SEMCONV_VERSION`, so semconv churn is a one-file edit. Retrieval chunk metadata is recorded as **parallel primitive arrays** (OTel attribute values cannot be arrays of objects), capped at the final hits. **`gen_ai.usage.*` is intentionally not captured** — the `RawGeneration` type drops the Workers AI usage block before the result surfaces, so no token cost is fabricated; `gen_ai.response.refused` is the honest substitute.

## Environment configuration

| Variable                        | Kind                           | Default                      | Purpose                                                                                                                                                                                                                                           |
| ------------------------------- | ------------------------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LANGFUSE_PUBLIC_KEY`           | secret (`wrangler secret put`) | —                            | Langfuse OTLP basic-auth public key (gates the export path)                                                                                                                                                                                       |
| `LANGFUSE_SECRET_KEY`           | secret (`wrangler secret put`) | —                            | Langfuse OTLP basic-auth secret key (gates the export path)                                                                                                                                                                                       |
| `LANGFUSE_BASE_URL`             | var                            | `https://cloud.langfuse.com` | Langfuse host; the OTLP endpoint is `${base}/api/public/otel/v1/traces`                                                                                                                                                                           |
| `OTEL_SEMCONV_STABILITY_OPT_IN` | var (`wrangler.jsonc`)         | `gen_ai_latest_experimental` | **Defensive only.** Standard OTel tooling reads this; `@microlabs/otel-cf-workers` does **not**, and `semconv.ts` pins the `gen_ai.*` names directly. It is set for forward-compat / standard-tooling alignment, not as an active runtime switch. |
| `AI_GATEWAY_ID`                 | var (`wrangler.jsonc`)         | `""` (no-op)                 | Routes the `env.AI` binding calls through a Cloudflare AI Gateway (D29). Empty → the binding is called directly. Set to the gateway slug (`icc`) to enable caching / analytics / retries. Not a secret.                                           |

### Unconfigured → no-op export path

When `LANGFUSE_PUBLIC_KEY` / `LANGFUSE_SECRET_KEY` are absent, [`resolveTelemetryConfig`](../src/observability/instrument.ts) returns a `NoopSpanExporter` — spans are still created and context propagated (so `trace.getActiveSpan()` works), but nothing leaves the Worker. This is the local-dev + offline-eval-gate path: `pnpm dev`, `pnpm check`, and the Promptfoo gate run with zero telemetry creds. **Sampling is 100%** (the library default; head/tail sampling is deferred until traffic justifies it).

### Deploy-time live-capture smoke

OTLP export is wired and unit-tested with an in-memory exporter; pointing at a real Langfuse project is a deploy-time check:

```sh
wrangler secret put LANGFUSE_PUBLIC_KEY
wrangler secret put LANGFUSE_SECRET_KEY
pnpm run deploy
# run any query against the deployed Worker (e.g. POST /api/answer), then
# confirm the invoke_agent trace lands in the Langfuse project UI.
```

The trace is ingested at `${LANGFUSE_BASE_URL}/api/public/otel/v1/traces`.

## AI Gateway routing

The co-located Workers AI calls (`env.AI`) are routed through a Cloudflare **AI Gateway**
(D29) for request caching, usage/cost analytics, logging, and retries. Routing is a single
`withGateway(ai, id)` decorator on the `AiRunner` seam, applied once in
[`src/server/adapters.ts`](../src/server/adapters.ts) when `AI_GATEWAY_ID` is set; it
composes _under_ the `Traced*` decorators, so the span hierarchy is unchanged. When
`AI_GATEWAY_ID` is empty the binding is called directly — **no-op routing** (local dev, the
offline eval gate, CI).

The gateway is created in the Cloudflare dashboard (there is no `wrangler ai-gateway`
command) with **"Authenticated Gateway" ON**: the `env.AI` binding authenticates implicitly
(it runs inside the account), so it works token-free while the public REST endpoint stays
locked — the `cf-aig-authorization` header only gates the REST/HTTP path the binding never
uses. The deployed slug is `icc`. Note Hyperdrive must reach Supabase over **IPv4** (the
Session Pooler on `:5432`, not the IPv6-only Transaction pooler on `:6543`). Gemini routing
through AI Gateway (D10/D11's original framing) is deferred with Gemini itself.

## Rate limiting

Cloudflare's native rate-limit binding, two endpoint-scoped limiters declared in [`wrangler.jsonc`](../wrangler.jsonc):

| Limiter            | Budget         | Routes                                       |
| ------------------ | -------------- | -------------------------------------------- |
| `AI_RATE_LIMITER`  | 20 req / 60 s  | `/api/answer`, `/api/propose`, `/api/mcp`    |
| `API_RATE_LIMITER` | 120 req / 60 s | `/api/audit`, `/api/retrieve`, `/api/decide` |

Enforcement is keyed `${route}:${ip}` (IP from `CF-Connecting-IP`) in [`src/server/rate-limit.ts`](../src/server/rate-limit.ts). The limit is **endpoint-scoped, not tool-scoped** — all four MCP tools share `AI_RATE_LIMITER` (per-tool budgets deferred). The binding is **absent in `wrangler dev`**, so `enforceRateLimit` **no-ops (allows)** locally and when unconfigured. Over the limit → `429 { error: 'Rate limit exceeded. Please retry shortly.' }` plus a `rate_limit.exceeded=true` attribute on the active span.

## Error contract

[`runApiRoute`](../src/server/http.ts) wraps every JSON route and centralizes: rate-limit enforcement, the single domain→HTTP-status map ([`jsonError`](../src/server/errors.ts): `validation→400`, `not_found→404`, `conflict→409`, `unprocessable→422`, `rate_limited→429`, `internal→500`), and span error recording. The **`{ error: string }` wire shape is preserved** (non-breaking for the workbench + MCP consumers); service outcome unions still model expected request states, and only _unexpected_ throws hit the generic safe 500.

On an unexpected throw, `runApiRoute` logs a structured line — `{ traceId, spanId, route, error }` — for `wrangler tail` ↔ Langfuse correlation (`traceId`/`spanId` from the total, never-throwing `activeTraceId()` / `activeSpanId()`), calls `recordError` to set the span status `ERROR`, and returns the route's generic 500 message. **No stack traces or credentials are leaked** to the client.

## Known issue — dev-mode OTel re-optimization

With the instrumented entry, `pnpm dev`'s **first** request can trigger a Vite dependency re-optimization + reload that leaves `@microlabs/otel-cf-workers` throwing `Config is undefined`, 500-ing every request until the dev server is **restarted** (the OTel dep is then pre-optimized). **Production builds are unaffected.** Workaround: restart `pnpm dev` once after the first request. A future `optimizeDeps.include` of the OTel packages would make this deterministic.

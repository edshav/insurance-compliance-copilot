# Decisions

An architecture decision log. Locked decisions are recorded first; framework-level choices marked **TBD** are resolved in the first build task (a current-docs pass) and filled in here. This file is a graded deliverable for the demo — keep it honest, including the things deliberately _not_ built.

Status legend: **DECIDED** · **TBD** (open, resolve before depending on it) · **DEFERRED** (intentionally out of the first version).

---

## D1 — Domain: insurance regulatory compliance · DECIDED

A regulatory-compliance copilot over public-domain US insurance statutes/regulations. Chosen for a clean public-domain corpus, a real structured-document "killer action" (a diff over a compliance register / policy clause / SOP), and the absence of an LLM-native incumbent owning the "ask the regulation → cited answer → propose a compliant change" workflow.

## D2 — Architecture: four-layer shape · DECIDED

RAG → evals → agent-native copilot (with HITL) → observability. Validated as the correct mid-2026 shape. Retrieval and evals carry specific upgrades over a naive baseline (D3, D5); the agent-UI and observability layers are modern as designed (D6, D7). See [docs/architecture.md](docs/architecture.md).

## D3 — Retrieval pipeline · DECIDED (the one shape locked up front)

Not naive `chunk → embed → top-k`. The pipeline is:

> contextual chunking (prepend section context to each chunk) → embed **and** BM25 index → hybrid retrieve (dense + sparse, fused via Reciprocal Rank Fusion) → rerank → generate with section-level citations → refuse-if-unsupported guard

…all wrapped in an **agentic retrieval loop** (retrieval-as-a-tool: the agent decides what/when to retrieve, rewrites the query, and self-checks retrieval sufficiency). The agentic path is **gated by a query-complexity classifier** so single-clause lookups stay cheap.

**Gate rule (the routing policy, stated so it isn't left implicit):** single-clause / single-entity lookups take the **cheap path** — one hybrid retrieve + rerank, **no loop, no query rewrite**; multi-clause, cross-reference, or sufficiency-uncertain queries escalate to the **full agentic loop** (rewrite → retrieve again → self-check). The loop _and_ query rewriting are both behind this gate — neither runs on the cheap path. A lightweight classifier (e.g. TF-IDF + SVM) is enough; legal/regulatory queries are among the most tractable to route, so the router itself stays cheap and is deliberately not over-built. Unconditional agentic retrieval would be over-engineering — the gate is what keeps this modern rather than over-built.

This shape is locked up front because retrofitting it onto a shipped naive core is effectively a rewrite (re-embedding with contextual prefixes, standing up a BM25 index, restructuring retrieval as a tool-loop).

**GraphRAG was considered and rejected** for this corpus — the evidence for graph-structured retrieval on regulatory text did not hold up; hybrid dense+sparse already captures the exact-term matching that statute/section tokens need.

## D4 — Agent altitude: single tool-calling agent · DECIDED

A single tool-calling agent, not a multi-agent system. The orchestration that matters here is the agentic _retrieval_ loop (D3), not agent-to-agent delegation. Multi-protocol, not multi-agent.

## D5 — Evals: offline golden-set + CI gate, error-analysis-first · DECIDED

Offline golden Q&A set (`question → authoritative answer + cited statute subsection`), scored for faithfulness and citation accuracy, wired into CI as a quality gate. Methodology is **error-analysis-first**: review 20–50 real traces and cluster failure modes _before_ building eval infrastructure, then build metrics from what's actually failing. Numeric reserve/calculation questions are excluded from the scored set. See [docs/evals.md](docs/evals.md).

## D6 — Agent / Copilot UI: generative UI + HITL · DECIDED (framework resolved — see D9/T4)

Generative-UI answer cards; for change-proposing actions, the agent proposes a diff to a structured artifact and requires human accept/reject before writing — **this substance is unchanged**. Tools/data are exposed via **MCP**. The agent↔user surface was originally specified as **AG-UI**; that sub-decision was **reversed in D9** (AG-UI has no SolidJS client) in favor of **TanStack AI's typed SSE streaming**. MCP remains the one standardized protocol; see D9 for the reversal rationale and the tradeoff (loss of AG-UI's standardized agent-UI protocol).

## D7 — Observability: span-based OpenTelemetry GenAI · DECIDED (vendor TBD — see T5)

Tracing from day one, span-based and hierarchical (`invoke_agent → chat → execute_tool`), over the **OpenTelemetry GenAI semantic conventions**, with dedicated retriever/reranker spans carrying chunk/score/version attributes. Also capture **token-usage / cost spans** (`gen_ai.client.token.usage`, already defined in the conventions) — near-free, and it makes per-query cost visible from traces (which pairs with the D3 gate's cost story).

**Emission (resolved in D9):** TanStack AI's `otelMiddleware` (`@tanstack/ai/middlewares/otel`) generates this hierarchy natively — a root span per `chat()`, child spans per agent-loop iteration, grandchild spans per tool call — with GenAI-semconv attributes and token/duration histograms. So the span shape above is largely **provided by the SDK** rather than hand-instrumented; the custom work is the dedicated retriever/reranker spans. The vendor _backend_ (Braintrust / LangSmith / OTel-native) is still open (T5).

**Spec caveat:** the OTel GenAI semantic conventions are still in **Development / experimental** status as of mid-2026 (agent/framework spans especially). **Pin the semconv version** and set `OTEL_SEMCONV_STABILITY_OPT_IN`; treat attribute names as subject to change. This is a known, managed risk, not a blocker.

## D8 — Repository structure: single repo, single package · DECIDED

One git repository, one `package.json` (the TanStack Start app — see D9) — **not** a workspace monorepo (pnpm/Turborepo/Nx), and not polyrepo. This is one linked system with a single deploy target (Cloudflare Workers — see D10) and a shared core: the section-level citation metadata and retrieval logic thread through ingest → retrieve → generate → eval, so every component is an importer of the same core on one release cadence. That is the canonical single-package profile; workspace tooling would add config, build orchestration, and cross-package wiring whose payoff only arrives with a second deployable or a published package — neither of which exists here.

Boundaries are kept by **domain folders** (`src/ingest`, `src/retrieval`, `src/agent`, `src/evals`, `src/observability`, `src/shared`, `src/routes`) plus an **import-boundary lint rule** (ESLint `no-restricted-imports` or dependency-cruiser) so modules import each other's public index, not internals — monorepo-grade separation of concerns without the plumbing. Evals and ingestion are scripts in this package (they exercise the real pipeline). The agent loop runs **in-process** via TanStack AI's `chat()`; MCP tools are exposed at an HTTP endpoint (a TanStack Start server route) and consumed **provider-routed** (`mcpTool({ server_url })` — the model provider connects to that endpoint as a remote MCP server), which means the MCP endpoint must be remotely reachable rather than an in-process stdio client. See D9.

**Graduate to workspaces only when** one becomes true: (1) the MCP server must run as a standalone process consumed by something other than the web app; (2) ingestion/evals grow heavy or polyglot deps (e.g. a Python sidecar) unwanted in the web app's install; (3) a second deployable appears (e.g. a re-indexing worker). Extracting a clean folder into `packages/` later is a mechanical refactor; the asymmetry (splitting out is cheap, merging over-split packages back is not) is why this starts simple.

## D9 — Framework stack: TanStack Start (Solid) + TanStack AI · DECIDED (resolves T4; reverses the AG-UI part of D6) · 2026-06-04

Replaces the originally-planned **Next.js + React + AG-UI/CopilotKit** stack with a cohesive, single-vendor TanStack stack:

- **Meta-framework / UI:** **TanStack Start** on **SolidJS** (`@tanstack/solid-start` + `@tanstack/solid-router`) — full-document SSR, streaming, server functions, Vite-based. Replaces Next.js.
- **Agent / chat layer:** **TanStack AI** (`@tanstack/ai` + a provider adapter + `@tanstack/ai-solid` hooks) — provider-agnostic (OpenAI / Anthropic / Gemini / Ollama), type-safe, streaming + tool calling. This is the concrete resolution of "the open source AI SDK."

**Why.** (1) One designed-to-interlock stack (Start + Router + Query + AI) instead of stitching Next.js + a separate AI SDK + CopilotKit. (2) `@tanstack/ai-solid` ships first-class Solid bindings where most AI SDKs have dropped Solid — so Solid + TanStack AI is the _natural_ pairing, not a compromise. (3) Solid's fine-grained reactivity suits streaming-token / generative-UI answer cards (signal-per-delta, no virtual-DOM diffing). (4) **TanStack AI's `otelMiddleware` natively emits the D7 span hierarchy** (root per `chat()` → child per agent-loop iteration → grandchild per tool call) with GenAI-semconv attributes + token/duration histograms — so the observability layer is largely provided, not hand-rolled.

**The reversal (kept honest).** AG-UI (D6) is **retired** as the agent↔user surface: it has **no SolidJS client** — its only supported frontend clients are CopilotKit (React) and Terminal+Agent. The agent↔user surface becomes **TanStack AI's typed SSE streaming**. We verified AG-UI _could_ have been preserved on Solid via its framework-agnostic core (`@ag-ui/core` / `@ag-ui/client` are framework-neutral — subscribe to the event observable, map events to Solid signals, hand-build the UI) and deliberately chose **stack cohesion over preserving the protocol**. **Tradeoff acknowledged:** we lose AG-UI's standardized, cross-vendor agent-UI protocol and the interop / "protocol-literacy" signal it carried — this weakens the "multi-protocol" framing in D4. **MCP remains the one standardized protocol**, now exposed **provider-routed** under TanStack AI (`mcpTool({ server_url })`: the model provider connects to our MCP endpoint as a remote server), not via an in-process MCP client. Net: MCP survives; its topology shifts to a remotely-reachable HTTP endpoint.

**Risk (managed).** TanStack Start's Solid target and TanStack AI are both **young (pre-1.0 / early)** — a real churn/debugging risk for a project whose pitch is credibility. Mitigation: pin exact versions, keep the agent-UI layer thin, and treat the retrieval/evals core (D3/D5) — which is framework-independent — as the part that must not slip. SolidJS itself (1.x) is stable; the maturity risk is concentrated in Start-on-Solid and TanStack AI. **Revisit trigger:** if Start-on-Solid or `@tanstack/ai-solid` proves unstable during the build, the fallback is TanStack Start + **React** (which restores AG-UI/CopilotKit), not a return to Next.js.

## D10 — Cloud host: Cloudflare Workers (with co-located Workers AI) · DECIDED · 2026-06-04

Host the TanStack Start app on **Cloudflare Workers** (Workers **Paid**, ~$5/mo — the free plan's 10 ms CPU cap is too tight). TanStack Start is host-agnostic (Nitro-based; targets include Workers, Netlify, Vercel, Railway, Fly, Node/Bun), so this is a free choice — and the deciding factor is **co-location**: one platform serves the web app _and_, via the `env.AI` binding, the retrieval-support models — embeddings + reranker + a cheap-path LLM — at zero egress and one bill (D11).

**Why Workers over a persistent Node container (the obvious default).** The standing case against serverless for this app — the agentic loop hitting a function timeout, and `pg` failing at the edge — does **not** apply to Workers specifically. Cloudflare bills **CPU time, which excludes time spent awaiting `fetch()` / DB calls**; the agentic loop is almost entirely _waiting on Gemini_, so it doesn't burn the budget, and the CPU cap is **30 s default, configurable to 5 min** (`cpu_ms`) while typical Workers use ~2–20 ms. Postgres is first-party: **`pg` + `nodejs_compat` + Hyperdrive** (Cloudflare's "Connect to Supabase with Hyperdrive using node-postgres" guide), and **Hyperdrive maintains the connection pool** — actively _solving_ the serverless→Postgres connection-storm problem rather than suffering it. Workers ≠ Lambda-style functions: the wall-clock-timeout-clips-the-stream failure mode is a Netlify/Vercel-**functions** concern, not a Workers one (Workers stream as long as the client stays connected).

**What the platform provides (verified).** First-class TanStack Start support — scaffold `npm create cloudflare@latest -- <app> --framework=tanstack-start`, the `@cloudflare/vite-plugin` (`viteEnvironment: { name: "ssr" }`), `compatibility_flags: ["nodejs_compat"]`, SSR + streaming as core features, and `env` bindings (from `"cloudflare:workers"`) for **AI, Hyperdrive, KV, R2, Durable Objects, Queues**. Plus **AI Gateway** in front of Gemini (request caching, cost/latency + usage analytics, observability — pairs with D7 and makes the deferred semantic-caching tier largely additive).

**The cost of the edge model (honest).** Workers gives **no long-lived process and no in-process state** — every request is a fresh isolate. State must externalize: the **D3 sparse/BM25 side lives in Postgres full-text (tsvector + GIN)**, not an in-memory index, and the TF-IDF/SVM router loads from KV/R2 (or runs inline). Acceptable for a hybrid-on-pgvector design, but a constraint Workers _forces_ onto the already pre-1.0 D9 stack.

**Risk + de-risk gate.** The official Cloudflare guide's entrypoint is `@tanstack/react-start/server-entry` — **React-flavored**; our D9 stack is Start-on-**Solid**, younger and off the documented happy-path. **Gate:** before committing the build to this host, run a throwaway **Start-on-Solid → Workers deploy spike** (hello-world SSR + one streamed `env.AI` call). If the Solid target won't deploy cleanly, the D9 React fallback _also_ restores the documented Cloudflare path — so that fallback is now doubly motivated.

## D11 — LLM providers: Gemini (reasoning) + Cloudflare Workers AI (co-located retrieval stack) · DECIDED (resolves T1's provider half) · 2026-06-04

A **two-provider topology**, enabled by hosting on Workers (D10). This is still a **single tool-calling agent** (D4) — only the _model behind each path_ differs.

- **Reasoning / full agentic loop → Google Gemini.** `@tanstack/ai-gemini` → `geminiText(...)`, verified for **tool calling** (Zod-schema tools) + streaming via `chat()` — the prerequisites for the D3 loop and the generative-UI token stream. **Gemini Pro** runs the full agentic loop (multi-clause / cross-reference / sufficiency-uncertain queries), routed through Cloudflare **AI Gateway** (D10). This is the model the credibility pitch leans on — kept strong on purpose.
- **Cheap path → co-located Cloudflare Workers AI.** The D3 query-complexity gate becomes a **locality gate**: single-clause lookups are answered by a Workers AI tool-calling chat model via the `env.AI` binding — zero egress, near-zero latency. The cheap path runs **no tool-loop** (D3: retrieve + rerank only), so it needs **no provider-routed MCP** — the topology stays clean (provider-routed MCP is the Gemini full-loop only). Callable via `env.AI.run()` directly or Workers AI's OpenAI-compatible endpoint.
- **Embeddings → D5 bake-off, not yet locked.** Two candidates: Gemini `gemini-embedding-001` (input limit 2,048; flexible dims 128–3072, L2-normalize for non-default) vs. co-located Workers AI `@cf/baai/bge-m3` (1024-dim, in-process via `env.AI`, zero egress). TanStack AI **ships no embeddings**, so either way the embedding client is separate from the chat SDK. **The embedding model is load-bearing for retrieval quality and is the expensive thing to change after indexing (re-embed = D3 rewrite-class), so it is chosen by the D5 error-analysis bake-off on the insurance corpus — co-location is the tiebreaker, not the selector.** Use asymmetric retrieval (`RETRIEVAL_DOCUMENT` indexing / `RETRIEVAL_QUERY` query-time) whichever wins.
- **Reranker (T3) → resolved-in-principle to co-located Workers AI `@cf/baai/bge-reranker-base`** (query + contexts → relevance scores, `top_k`; in-process via `env.AI`), still earned by the same D5 check vs Cohere/Voyage. Pulls T3 into the host platform — one fewer external vendor.

**Still open (tuning, not vendor):** exact Gemini tier per path, which cheap-path Workers AI model, the embedding model + dimension (the bake-off above), and cost/latency — finalized by **error-analysis (D5)**.

**Why this shape.** Co-location (D10) makes embeddings + rerank + the cheap-path model zero-egress, one-bill, in-process, while **Gemini Pro keeps the heavy reasoning strong** — open self-hosted models are fine for the cheap path / router but riskier for a grounded _compliance_ answer. **Faithfulness is proven by the D5 eval gate, not vendor reputation**, and the stack stays reversible: per D9 the Gemini adapter swaps to `@tanstack/ai-anthropic` / `-openai` in one line, and the Workers AI candidates fall back to Gemini-embeddings / Cohere-rerank if the evals say so.

---

## Open — resolve in the first build task (current-docs pass)

| #      | Decision                      | Notes                                                                                                                   |
| ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **T1** | LLM model + embedding model   | **RESOLVED (D11):** two-provider topology — **Gemini Pro** (full loop, via AI Gateway) + co-located **Workers AI** cheap path (`env.AI`). Embedding model is a **D5 bake-off**: `gemini-embedding-001` vs co-located `@cf/baai/bge-m3` — chosen by error-analysis (re-embed is rewrite-class), not up front. Remaining: tier per path, cheap-path model, embedding dim. |
| **T2** | Chunking parameters           | Chunk size / overlap / section-boundary strategy for statute text; record what error-analysis shows.                    |
| **T3** | Reranker                      | **Candidate resolved (D11):** co-located Workers AI `@cf/baai/bge-reranker-base` via `env.AI` (zero egress) — still earned by the D5 eval check vs Cohere/Voyage. Budget its _incremental_ contribution honestly (a small delta on top of contextual + hybrid). |
| **T4** | Copilot UI framework          | **RESOLVED (D9):** TanStack Start (SolidJS) + `@tanstack/ai-solid`. CopilotKit/AG-UI rejected — no SolidJS client.       |
| **T5** | Eval tooling + tracing vendor | Tracing **emission** resolved (D9): TanStack AI `otelMiddleware` emits OTel GenAI spans. Still TBD: eval tooling (Ragas/DeepEval/…) + tracing **backend** (Braintrust/LangSmith/OTel-native). |
| **T6** | Corpus: state selection       | One or two states with a rich public trail (DOI bulletins, market-conduct exams). See [docs/corpus.md](docs/corpus.md). |

---

## Deferred — intentionally not in the first version

These are additive (they layer onto the core without a rewrite) and are documented here as deliberate scope, not omissions:

- **Online / production eval tier + feedback flywheel** — production traces → datasets → error analysis → eval improvements. The offline golden-set + CI gate is the core; the online tier consumes the traces already being emitted.
- **Guardrail spans** — surfacing the refuse-if-unsupported guard as an explicit guardrail span.
- **Context / memory management** — not warranted for a single-corpus citation-grounded app at this stage.
- **Semantic caching** — a production cost/latency optimization, not a demo necessity. (Cloudflare **AI Gateway** (D10) already provides request caching + usage analytics, so this layers on as largely a config concern rather than new infra.)
- **A2A (agent-to-agent)** — no agent delegation in scope.

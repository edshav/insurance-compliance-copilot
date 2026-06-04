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

## D6 — Agent / Copilot UI: generative UI + HITL · DECIDED (framework TBD — see T4)

Generative-UI answer cards; for change-proposing actions, the agent proposes a diff to a structured artifact and requires human accept/reject before writing. Protocol altitude is explicit: tools/data exposed via **MCP**, the agent↔user surface via **AG-UI**.

## D7 — Observability: span-based OpenTelemetry GenAI · DECIDED (vendor TBD — see T5)

Tracing from day one, span-based and hierarchical (`invoke_agent → chat → execute_tool`), over the **OpenTelemetry GenAI semantic conventions**, with dedicated retriever/reranker spans carrying chunk/score/version attributes. Also capture **token-usage / cost spans** (`gen_ai.client.token.usage`, already defined in the conventions) — near-free, and it makes per-query cost visible from traces (which pairs with the D3 gate's cost story).

**Spec caveat:** the OTel GenAI semantic conventions are still in **Development / experimental** status as of mid-2026 (agent/framework spans especially). **Pin the semconv version** and set `OTEL_SEMCONV_STABILITY_OPT_IN`; treat attribute names as subject to change. This is a known, managed risk, not a blocker.

## D8 — Repository structure: single repo, single package · DECIDED

One git repository, one `package.json` (the Next.js app) — **not** a workspace monorepo (pnpm/Turborepo/Nx), and not polyrepo. This is one linked system with a single deploy target (cloud platform for deploying and hosting web applications) and a shared core: the section-level citation metadata and retrieval logic thread through ingest → retrieve → generate → eval, so every component is an importer of the same core on one release cadence. That is the canonical single-package profile; workspace tooling would add config, build orchestration, and cross-package wiring whose payoff only arrives with a second deployable or a published package — neither of which exists here.

Boundaries are kept by **domain folders** (`src/ingest`, `src/retrieval`, `src/agent`, `src/evals`, `src/observability`, `src/shared`, `src/app`) plus an **import-boundary lint rule** (ESLint `no-restricted-imports` or dependency-cruiser) so modules import each other's public index, not internals — monorepo-grade separation of concerns without the plumbing. Evals and ingestion are scripts in this package (they exercise the real pipeline), and MCP tools are served from a Next.js route via the open source AI SDK (the agent is in-process, not a separate consumer).

**Graduate to workspaces only when** one becomes true: (1) the MCP server must run as a standalone process consumed by something other than the web app; (2) ingestion/evals grow heavy or polyglot deps (e.g. a Python sidecar) unwanted in the web app's install; (3) a second deployable appears (e.g. a re-indexing worker). Extracting a clean folder into `packages/` later is a mechanical refactor; the asymmetry (splitting out is cheap, merging over-split packages back is not) is why this starts simple.

---

## Open — resolve in the first build task (current-docs pass)

| #      | Decision                      | Notes                                                                                                                   |
| ------ | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **T1** | LLM model + embedding model   | LLM provider; pick the specific model tier + embedding model and record cost/latency tradeoffs.                         |
| **T2** | Chunking parameters           | Chunk size / overlap / section-boundary strategy for statute text; record what error-analysis shows.                    |
| **T3** | Reranker                      | Which reranker; budget its _incremental_ contribution honestly (it's a small delta on top of contextual + hybrid).      |
| **T4** | Copilot UI framework          | CopilotKit/AG-UI vs Mastra (TS-native orchestration) vs hand-rolled. Decide against current docs.                       |
| **T5** | Eval tooling + tracing vendor | Ragas/DeepEval vs alternatives; Braintrust vs LangSmith vs OTel-native. Must emit OTel GenAI spans regardless.          |
| **T6** | Corpus: state selection       | One or two states with a rich public trail (DOI bulletins, market-conduct exams). See [docs/corpus.md](docs/corpus.md). |

---

## Deferred — intentionally not in the first version

These are additive (they layer onto the core without a rewrite) and are documented here as deliberate scope, not omissions:

- **Online / production eval tier + feedback flywheel** — production traces → datasets → error analysis → eval improvements. The offline golden-set + CI gate is the core; the online tier consumes the traces already being emitted.
- **Guardrail spans** — surfacing the refuse-if-unsupported guard as an explicit guardrail span.
- **Context / memory management** — not warranted for a single-corpus citation-grounded app at this stage.
- **Semantic caching** — a production cost/latency optimization, not a demo necessity.
- **A2A (agent-to-agent)** — no agent delegation in scope.

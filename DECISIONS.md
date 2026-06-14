# Decisions

An architecture decision log. Locked decisions are recorded first; framework-level choices marked **TBD** are resolved in the first build task (a current-docs pass) and filled in here. This file is a graded deliverable for the demo — keep it honest, including the things deliberately _not_ built.

Status legend: **DECIDED** · **TBD** (open, resolve before depending on it) · **DEFERRED** (intentionally out of the first version) · **SUPERSEDED** (replaced by a later decision; kept for the honest trail).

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

**Landed (this slice).** The gate + loop are built in `src/retrieval/loop/`. The router is a **pure heuristic** (`classifyComplexity`: ≥2 distinct section tokens / cross-reference phrases / comparison framing → complex; everything else cheap) — **not** the named TF-IDF/SVM, deliberately: a trained classifier needs labeled query traces that don't exist until M3 error-analysis, so training one now would invent labels up front against the error-analysis-first discipline; the interface is identical, so a classifier drops in later. The loop is **orchestrated** (deterministic control flow; `plan`/`assess` are LLM sub-steps behind a swappable `LoopReasoner`), not yet a Gemini tool-calling agent — that substrate is the M3 swap (D18), and it's a substrate change, not a logic rewrite. Routing is pre-retrieval only for v1; cheap→complex escalation-on-low-confidence is left as a marked extension point (it needs the D5-tuned relevance floor).

## D4 — Agent altitude: single tool-calling agent · DECIDED

A single tool-calling agent, not a multi-agent system. The orchestration that matters here is the agentic _retrieval_ loop (D3), not agent-to-agent delegation. Multi-protocol, not multi-agent.

## D5 — Evals: offline golden-set + CI gate, error-analysis-first · DECIDED

Offline golden Q&A set (`question → authoritative answer + cited statute subsection`), scored for faithfulness and citation accuracy, wired into CI as a quality gate. Methodology is **error-analysis-first**: review 20–50 real traces and cluster failure modes _before_ building eval infrastructure, then build metrics from what's actually failing. Numeric reserve/calculation questions are excluded from the scored set. **Baselines for the headline number:** the measured before/after runs naive retrieval → the full pipeline (D3); Cloudflare **AI Search** (its managed end-to-end RAG) is **rejected as the system** — it black-boxes the chunking / retrieval / citation-span layers that are this project's deliverable, so faithfulness/citation scoring and error-analysis-first can't reach inside it — but it is a candidate **managed-RAG middle baseline** (naive → managed AI Search → our custom pipeline), upgrading the story from "we beat naive" to "we beat the off-the-shelf managed product too." See [docs/evals.md](docs/evals.md).

**Error-analysis findings (2026-06-13).** First pass over **32 real-adapter traces** (`@cf/baai/bge-m3` + `@cf/baai/bge-reranker-base` + `@cf/meta/llama-3.1-8b-instruct-fast`, corpus `ea5bae9`) of the current pipeline on the CA corpus — code in `src/evals`, data + writeup in [evals/error-analysis/report.md](evals/error-analysis/report.md). **Clusters (multi-label; 23/32 failing, 9/32 correct — all 9 the correctly-refused no-answer set, so the refuse guard is the one component clean):** `over-refused` ×22 (dominant — retrieval frequently surfaced the controlling section at rank 1 ≈1.0, but the Layer-3 verbatim quote-verification dropped every claim → `no_verified_claims`; the bottleneck is **generation, not retrieval**), `wrong-passage` ×5 (multi-clause / abstract questions; retrieval is **bimodal** — direct single-section lookups land rank-1 ≈1.0, conceptual / "our-SOP-says-X" framings score <0.15), `incomplete-answer` / answered-but-wrong ×1 (the lone answered trace misstates acknowledgement as 40 days by citing the accept/deny passage — the claim↔quote **entailment** gap the guard deliberately does not check). **Labeling stays human-assigned** — labels were AI-drafted then **human-reviewed-and-attested** (`labeler: "human"`); no automated judge sits in the pipeline (that is the deferred online-eval tier's job, not this offline pass). **Resolves:** the complexity gate **under-routes** (1/32 complex — `classifyComplexity` keys on section tokens in the _query_, but the questions are natural language, so the section numbers live in the expected answer), and the **refuse-guard/generation contract is the #1 tuning lever** (prompt the generator to copy verbatim / normalize quote-matching / add claim-text entailment scoring). **Leaves deferred pending the golden set:** `relevanceFloor` (supported vs. unsupported rerank distributions **overlap** — unsupported `q-federal-flood` 0.52 vs. supported `q-reg-payment-30` 0.54 — so no clean floor yet, the design's open risk realized), retrieve depth (`denseK`/`sparseK`/`finalK`/`contextTopN`), loop `maxIterations`/`contextCap` (un-calibratable from a one-complex pool), and the embedding/dimension bake-off (D11). **Regression-seed policy:** every labeled failure selected for follow-up becomes a **candidate** regression seed _after cluster-level dedup_ (the ~17 near-identical over-refusals collapse to one seed; ~5 seeds total). **Dependency note:** the run surfaced that Cloudflare **deprecated `@cf/meta/llama-3.1-8b-instruct`** (2026-05-30, HTTP 410) — the cheap-path generator + loop-reasoner + workbench-proposer default — so it was swapped project-wide to the live `@cf/meta/llama-3.1-8b-instruct-fast` successor (which also un-breaks `/api/answer` + `/api/propose`); the findings are of that model.

**Golden-set findings (2026-06-13).** The golden Q&A set + adversarial no-answer set landed (`evals/golden/`), executing D5's "golden set" half. Citations are **DOI-mined** (CA market-conduct exam documents — a FAIR Plan property-claims exam report + an Access auto-claims Order to Show Cause — fetched deterministically via `curl` + `gs -sDEVICE=txtwrite`, no LLM paraphrase) and answer values are **reg-text-grounded** (read from `corpus/ca/structured`); the per-deadline `expectedFacts` (acknowledgement 15 / accept-deny 40 / payment 30) encode the Cluster-C entailment trap as machine-checkable assertions, and the 5 dedup'd regression seeds carry `regressionOf`. **32 answerable items (97% report-backed) + 12 no-answer items.** The set is **agent-curated pending human audit** (`curatedBy:'agent'`, `humanAudited:false`) — honestly distinct from `labels.json`'s genuine human attestation. A **coverage policy** is CI-asserted (`validate:golden`): the five core-spine sections each present, ≥6 multi-section items, ≥60% report-backed to bound the enacted-text fallback, and no top-level section over ⅓ — measured by **citation-touches**, not item count (the spec prose said "items," but the design's own healthy-set fixture only holds under a touches denominator, since multi-section items legitimately touch several spine sections; resolved to touches so the cap stays satisfiable). The faithfulness/citation-span **scorers** and the **Promptfoo gate** have since landed — see the following entries.

**Metrics/scorers landed (2026-06-13).** The faithfulness + citation-span scorers landed (`src/evals/score.ts`, `judge.ts`): six metrics grouped retrieval/generation/refusal — citation-span validity (vs. enacted corpus text), citation accuracy (precision/recall/F1, directional coverage), fact-faithfulness (a high-precision same-unit contradiction detector encoding the Cluster-C 40-vs-15 trap), semantic faithfulness behind a narrow `Judge` seam (`FakeJudge` now; Gemini deferred), refusal precision/recall, and a citation-centric retrieval diagnostic. A `#/shared` `text-match` fold is shared by the pipeline guard and the span scorer so they can never disagree. Pass thresholds are centralized (`DEFAULT_THRESHOLDS`) and Promptfoo/D5-overridable — scorers own the continuous score, the gate owns the cutoff. `eval:score` captures golden outputs (creds-gated) → a layer-grouped `scorecard.json`. The Promptfoo CI gate and naive→full delta have since landed (see next entry); the real Gemini judge remains deferred. Committed score artifacts stay small (Langfuse is the at-scale store, D14).

**Promptfoo gate + naive→full delta landed (2026-06-13).** Approach A (shared scorers): the per-item `score.ts` scorers are the single truth; `scoreGoldenSet` (via `eval:delta`) measures, thin Promptfoo JS assertions gate. The gate is a **frozen-capture replay** (deterministic, fork-safe, no secrets) — a conscious narrowing of D14's "pipeline as a custom provider": the real pipeline runs in `eval:delta`, and a live Promptfoo provider is deferred (YAGNI). The **naive baseline** re-embeds body-only text under a `<model>-body` embedder id in the same `embeddings` table (no migration), dense-only retrieve, same generate+refuse guard, isolating the retrieval-stack lift. CI threshold is a **regression floor** (`EVAL_GATE_FLOOR`), seeded from the measured pass rate (D5: not guessed), kept distinct from `current`/`target`. Staleness is guarded by hashing the golden data + the `src/retrieval` source (NOT scorer-version — scorers run live). `FakeJudge` retained; the real Gemini grader and per-metric hard floors stay deferred.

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

> **Partly SUPERSEDED (2026-06-06).** The _framework target_ (Solid) is reversed by **D16** — TanStack Start now runs on **React**. The **TanStack AI** half stands (now `@tanstack/ai-react`, the more mature adapter). The AG-UI retirement rationale below is revisited by **D17**: AG-UI becomes a preserved future drop-in (via TanStack AI's bidirectional AG-UI compliance), not a hard retirement.

Replaces the originally-planned **Next.js + React + AG-UI/CopilotKit** stack with a cohesive, single-vendor TanStack stack:

- **Meta-framework / UI:** **TanStack Start** on **SolidJS** (`@tanstack/solid-start` + `@tanstack/solid-router`) — full-document SSR, streaming, server functions, Vite-based. Replaces Next.js.
- **Agent / chat layer:** **TanStack AI** (`@tanstack/ai` + a provider adapter + `@tanstack/ai-solid` hooks) — provider-agnostic (OpenAI / Anthropic / Gemini / Ollama), type-safe, streaming + tool calling. This is the concrete resolution of "the open source AI SDK."

**Why.** (1) One designed-to-interlock stack (Start + Router + Query + AI) instead of stitching Next.js + a separate AI SDK + CopilotKit. (2) `@tanstack/ai-solid` ships first-class Solid bindings where most AI SDKs have dropped Solid — so Solid + TanStack AI is the _natural_ pairing, not a compromise. (3) Solid's fine-grained reactivity suits streaming-token / generative-UI answer cards (signal-per-delta, no virtual-DOM diffing). (4) **TanStack AI's `otelMiddleware` natively emits the D7 span hierarchy** (root per `chat()` → child per agent-loop iteration → grandchild per tool call) with GenAI-semconv attributes + token/duration histograms — so the observability layer is largely provided, not hand-rolled.

**The reversal (kept honest).** AG-UI (D6) is **retired** as the agent↔user surface: it has **no SolidJS client** — its only supported frontend clients are CopilotKit (React) and Terminal+Agent. The agent↔user surface becomes **TanStack AI's typed SSE streaming**. We verified AG-UI _could_ have been preserved on Solid via its framework-agnostic core (`@ag-ui/core` / `@ag-ui/client` are framework-neutral — subscribe to the event observable, map events to Solid signals, hand-build the UI) and deliberately chose **stack cohesion over preserving the protocol**. **Tradeoff acknowledged:** we lose AG-UI's standardized, cross-vendor agent-UI protocol and the interop / "protocol-literacy" signal it carried — this weakens the "multi-protocol" framing in D4. **MCP remains the one standardized protocol**, now exposed **provider-routed** under TanStack AI (`mcpTool({ server_url })`: the model provider connects to our MCP endpoint as a remote server), not via an in-process MCP client. Net: MCP survives; its topology shifts to a remotely-reachable HTTP endpoint.

**Risk (managed).** TanStack Start's Solid target and TanStack AI are both **young (pre-1.0 / early)** — a real churn/debugging risk for a project whose pitch is credibility. Mitigation: pin exact versions, keep the agent-UI layer thin, and treat the retrieval/evals core (D3/D5) — which is framework-independent — as the part that must not slip. SolidJS itself (1.x) is stable; the maturity risk is concentrated in Start-on-Solid and TanStack AI. **Revisit trigger:** if Start-on-Solid or `@tanstack/ai-solid` proves unstable during the build, the fallback is TanStack Start + **React** (which restores AG-UI/CopilotKit), not a return to Next.js.

## D10 — Cloud host: Cloudflare Workers (with co-located Workers AI) · DECIDED · 2026-06-04

> **Amended by D16 (2026-06-06).** The host choice (Cloudflare Workers) stands unchanged. The de-risk spike below ran on **Solid**; the React pivot (D16) lands the app on Cloudflare's **documented happy-path** entrypoint (`@tanstack/react-start/server-entry`) — the React-flavored path this section flagged as off-our-path is now _our_ path, so the host choice is more supported under React, not less. React-on-Workers sharp edges are catalogued in **D17**.

Host the TanStack Start app on **Cloudflare Workers** (Workers **Paid**, ~$5/mo — the free plan's 10 ms CPU cap is too tight). TanStack Start is host-agnostic (Nitro-based; targets include Workers, Netlify, Vercel, Railway, Fly, Node/Bun), so this is a free choice — and the deciding factor is **co-location**: one platform serves the web app _and_, via the `env.AI` binding, the retrieval-support models — embeddings + reranker + a cheap-path LLM — at zero egress and one bill (D11).

**Why Workers over a persistent Node container (the obvious default).** The standing case against serverless for this app — the agentic loop hitting a function timeout, and `pg` failing at the edge — does **not** apply to Workers specifically. Cloudflare bills **CPU time, which excludes time spent awaiting `fetch()` / DB calls**; the agentic loop is almost entirely _waiting on Gemini_, so it doesn't burn the budget, and the CPU cap is **30 s default, configurable to 5 min** (`cpu_ms`) while typical Workers use ~2–20 ms. Postgres is first-party: **`pg` + `nodejs_compat` + Hyperdrive** (Cloudflare's "Connect to Supabase with Hyperdrive using node-postgres" guide), and **Hyperdrive maintains the connection pool** — actively _solving_ the serverless→Postgres connection-storm problem rather than suffering it. Workers ≠ Lambda-style functions: the wall-clock-timeout-clips-the-stream failure mode is a Netlify/Vercel-**functions** concern, not a Workers one (Workers stream as long as the client stays connected).

**What the platform provides (verified).** First-class TanStack Start support — scaffold `npm create cloudflare@latest -- <app> --framework=tanstack-start`, the `@cloudflare/vite-plugin` (`viteEnvironment: { name: "ssr" }`), `compatibility_flags: ["nodejs_compat"]`, SSR + streaming as core features, and `env` bindings (from `"cloudflare:workers"`) for **AI, Hyperdrive, KV, R2, Durable Objects, Queues**. Plus **AI Gateway** in front of Gemini (request caching, cost/latency + usage analytics, observability — pairs with D7 and makes the deferred semantic-caching tier largely additive).

**The cost of the edge model (honest).** Workers gives **no long-lived process and no in-process state** — every request is a fresh isolate. State must externalize: the **D3 sparse/BM25 side lives in Postgres full-text (tsvector + GIN)**, not an in-memory index, and the TF-IDF/SVM router loads from KV/R2 (or runs inline). Acceptable for a hybrid-on-pgvector design, but a constraint Workers _forces_ onto the already pre-1.0 D9 stack.

**Risk + de-risk gate.** The official Cloudflare guide's entrypoint is `@tanstack/react-start/server-entry` — **React-flavored**; our D9 stack is Start-on-**Solid**, younger and off the documented happy-path. **Gate:** before committing the build to this host, run a throwaway **Start-on-Solid → Workers deploy spike** (hello-world SSR + one streamed `env.AI` call). If the Solid target won't deploy cleanly, the D9 React fallback _also_ restores the documented Cloudflare path — so that fallback is now doubly motivated.

### D10 — Spike result · ✅ PASS · 2026-06-04

The de-risk gate was executed (spec: [docs/superpowers/specs/2026-06-04-d10-solid-workers-spike-design.md](docs/superpowers/specs/2026-06-04-d10-solid-workers-spike-design.md); plan: [docs/superpowers/plans/2026-06-04-d10-solid-workers-spike.md](docs/superpowers/plans/2026-06-04-d10-solid-workers-spike.md)). **All five acceptance criteria passed on a live deploy** (`https://icc-d10-spike.<subdomain>.workers.dev`). The D9 React fallback is **not** triggered; proceed to the real scaffold on Start-on-Solid + Workers.

- **Deploy:** `wrangler deploy` succeeded; worker startup 15 ms; binding `env.AI → AI` confirmed in the deploy output.
- **SSR:** server HTML carried the rendered marker + embedded router state `s:"success",ssr:!0` (real SSR, not an empty hydration shell).
- **Streaming:** `env.AI.run('@cf/meta/llama-3.2-1b-instruct', { stream: true })` relayed token-by-token SSE through a **Solid server route**; a real browser rendered tokens incrementally to `status: done`.
- **Clean runtime:** `wrangler tail` showed `outcome: ok`, `exceptions: []`, `status 200` for every request — no `nodejs_compat`/module-resolution errors. Notably **`cpuTime ≈ 1 ms` on a `wallTime ≈ 450 ms` streaming request**, confirming this section's CPU-vs-wall-clock cost thesis on real hardware (the worker bills ~1 ms while awaiting the AI binding for ~450 ms).

**Resolved facts carried into the real scaffold (the spike's durable output — code discarded per Approach A):**

- **Scaffolder:** the non-deprecated CLI is **`@tanstack/cli create`** (`create-start-app` is deprecated). `--framework Solid --deployment cloudflare --package-manager pnpm` works and **wires the Cloudflare integration for Solid automatically** — the React-only-happy-path concern in the gate above proved **narrower than feared**: the scaffolder's `--deployment cloudflare` adapter is Solid-compatible, so no hand-assembly was needed.
- **Entrypoint:** `wrangler.jsonc` `"main": "@tanstack/solid-start/server-entry"` resolves directly (the `src/server.ts` `createServerEntry` fallback was unnecessary). Working config:

  ```jsonc
  {
    "compatibility_date": "2026-06-04",
    "compatibility_flags": ["nodejs_compat"],
    "main": "@tanstack/solid-start/server-entry",
    "observability": { "enabled": true },
    "ai": { "binding": "AI" }, // add manually; then `wrangler types` to type env.AI
  }
  ```

  `vite.config.ts` plugin order (scaffolder-generated): `cloudflare({ viteEnvironment: { name: 'ssr' } })` → `tanstackStart()` (from `@tanstack/solid-start/plugin/vite`) → `solidPlugin({ ssr: true })`.

- **Versions on the green build:** `@tanstack/solid-start@1.168.20`, `@tanstack/solid-router@1.170.11`, `solid-js@1.9.13`, `@cloudflare/vite-plugin@1.40.0`, `wrangler@4.98.0`, `vite@8.0.16`, `typescript@6.0.3`, `vite-plugin-solid@2.11.12`. **Bleeding-edge (Vite 8 / TS 6; scaffold pins `@tanstack/* latest`, unpinned) — pin exact versions at real-scaffold time** per the D9 maturity-risk note.
- **Package manager:** pnpm (invoke scripts as `pnpm run <script>` — `pnpm deploy` is a reserved built-in). Tailwind v4 is included by the scaffolder and cannot be opted out via flag — **ratified (not merely tolerated) in D15**, paired with Kobalte for accessible primitives.

## D11 — LLM providers: Gemini (reasoning) + Cloudflare Workers AI (co-located retrieval stack) · DECIDED (resolves T1's provider half) · 2026-06-04

> **Unaffected by D16 (the React pivot).** The provider topology is framework-independent; only the client hook layer changes (`@tanstack/ai-solid` → `@tanstack/ai-react`). `@tanstack/ai-gemini` + the Workers AI `env.AI` bindings are identical under React.

A **two-provider topology**, enabled by hosting on Workers (D10). This is still a **single tool-calling agent** (D4) — only the _model behind each path_ differs.

- **Reasoning / full agentic loop → Google Gemini.** `@tanstack/ai-gemini` → `geminiText(...)`, verified for **tool calling** (Zod-schema tools) + streaming via `chat()` — the prerequisites for the D3 loop and the generative-UI token stream. **Gemini Pro** (current catalog tier: **`gemini-3.1-pro`**, verified 2026-06) runs the full agentic loop (multi-clause / cross-reference / sufficiency-uncertain queries), **sourced from Google AI Studio** (the Gemini Developer API; prefer the **paid tier** — free-tier inputs may be used to improve Google's models, and our queries carry the insurer's SOP/clause text) and **routed through Cloudflare AI Gateway** (D10) for caching / analytics / retries. Cloudflare's model catalog lists Gemini as a **third-party, routed** model — inference and billing stay with Google; **Workers AI hosts only the open `@cf/…` models** (the cheap path + embedding/rerank candidates below), never Gemini. This is the model the credibility pitch leans on — kept strong on purpose.
- **Cheap path → co-located Cloudflare Workers AI.** The D3 query-complexity gate becomes a **locality gate**: single-clause lookups are answered by a Workers AI tool-calling chat model via the `env.AI` binding — zero egress, near-zero latency. The cheap path runs **no tool-loop** (D3: retrieve + rerank only), so it needs **no provider-routed MCP** — the topology stays clean (provider-routed MCP is the Gemini full-loop only). Callable via `env.AI.run()` directly or Workers AI's OpenAI-compatible endpoint.
- **Embeddings → D5 bake-off, not yet locked.** Candidates: Gemini `gemini-embedding-001` (input limit 2,048; flexible dims 128–3072, L2-normalize for non-default) vs. **co-located Workers AI** embedders — `@cf/baai/bge-m3` (1024-dim) and (newer in the catalog, verified 2026-06) `@cf/google/embeddinggemma-300m` (a Google-family embedder now Cloudflare-hosted — Google lineage _and_ zero egress, which the original bge-vs-Gemini framing treated as mutually exclusive) and `@cf/qwen/qwen3-embedding-0.6b`, all in-process via `env.AI`, zero egress. TanStack AI **ships no embeddings**, so either way the embedding client is separate from the chat SDK. **The embedding model is load-bearing for retrieval quality and is the expensive thing to change after indexing (re-embed = D3 rewrite-class), so it is chosen by the D5 error-analysis bake-off on the insurance corpus — co-location is the tiebreaker, not the selector.** Use asymmetric retrieval (`RETRIEVAL_DOCUMENT` indexing / `RETRIEVAL_QUERY` query-time) whichever wins.
- **Reranker (T3) → resolved-in-principle to co-located Workers AI `@cf/baai/bge-reranker-base`** (query + contexts → relevance scores, `top_k`; in-process via `env.AI`), still earned by the same D5 check vs Cohere/Voyage. Pulls T3 into the host platform — one fewer external vendor.
- **Vector store stays Postgres + pgvector — Cloudflare Vectorize considered and rejected.** Vectorize is **dense-only**; D3 retrieval is **hybrid** (dense + BM25/sparse via Postgres FTS, RRF-fused), so both halves must co-locate in one store. pgvector-in-Postgres (reached from Workers via Hyperdrive, D10) provides exactly that; Vectorize would split hybrid across two systems and turn RRF into a cross-store join.

**Still open (tuning, not vendor):** exact Gemini tier per path, which cheap-path Workers AI model, the embedding model + dimension (the bake-off above), and cost/latency — finalized by **error-analysis (D5)**.

**Phase A landed (PR #11 — embed + index).** The embed-and-store half is built: `src/retrieval/store` (pgvector + Postgres-FTS schema, transactional migration runner) plus the `index:corpus` orchestrator that embeds the committed CA chunks via the Workers AI embedder and upserts facts + vectors. One caveat tied to the bake-off above: Phase A's `002_embeddings.sql` provisionally types the `vec` column `vector(1024)` to match `@cf/baai/bge-m3`'s dimension so a real store can stand up now — a **placeholder, not the D5 selection**. Because pgvector fixes the column dimension at INSERT time, a different-dimension winner needs a `003_*` redim migration + a full re-embed (re-embed is already rewrite-class, per the embeddings bullet).

**Phase B landed (2026-06-09 — reach the store from Workers via Hyperdrive).** The D10 path is now proven end-to-end, not just spiked: the store runs on **Supabase** (pgvector enabled, migrations applied, 227 chunks indexed with real `@cf/baai/bge-m3`), reached from the Worker through the `HYPERDRIVE` binding. The `GET /api/retrieve` probe embeds a query **in-Worker via `env.AI`** and returns sane `denseSearch` top-k over Hyperdrive — exercising `pg` + `nodejs_compat` + Hyperdrive (D10) _and_ the in-Worker `env.AI` query-embedding the generate slice relies on. Verified live: the §2695.7(b) 40-day accept/deny subsections rank top for the proof-of-loss-deadline query, confirming the REST-indexed (`WorkersAiEmbedder`) and binding-queried (`env.AI`) `bge-m3` vectors are mutually comparable. Two constraints surfaced on first real contact and are fixed: (1) `@cf/baai/bge-m3` caps a single `/ai/run` request at **60k tokens**, so `WorkersAiEmbedder` batches — and the corpus tokenizes at **~1.14 tokens/char** (citations/section numbers are far denser than prose), which the batch estimator is calibrated against; (2) the **`#/retrieval` barrel must be free of module-eval side effects** to stay importable at the edge — `migrate.ts`'s top-level `fileURLToPath(import.meta.url)` crashed the bundled Worker (`import.meta.url` is undefined there) and is now deferred into `migrate()`.

**Why this shape.** Co-location (D10) makes embeddings + rerank + the cheap-path model zero-egress, one-bill, in-process, while **Gemini Pro keeps the heavy reasoning strong** — open self-hosted models are fine for the cheap path / router but riskier for a grounded _compliance_ answer. **Faithfulness is proven by the D5 eval gate, not vendor reputation**, and the stack stays reversible: per D9 the Gemini adapter swaps to `@tanstack/ai-anthropic` / `-openai` in one line, and the Workers AI candidates fall back to Gemini-embeddings / Cohere-rerank if the evals say so.

## D12 — Corpus: California, single state (v1) — UCSPA §790.03 + Fair Claims Settlement Practices Regs (10 CCR §2695) + DOI market-conduct trail · DECIDED (resolves T6) · 2026-06-04

The corpus is **California's enacted insurance law on claims handling**, one state for v1:

- **Statute → California Insurance Code §790.03** (Unfair Practices Act). **§790.03(h)** enumerates the unfair _claims-settlement_ practices — the substantive backbone of the domain. Public domain as a government edict; official full text on `leginfo.legislature.ca.gov`.
- **Regulations → Fair Claims Settlement Practices Regulations, 10 CCR §2695.1–2695.14** (Title 10 → Ch. 5 → Subchapter 7.5). Densely structured and subsection-rich: §2695.3 (file/record documentation), §2695.5 (duties upon receipt of communications), §2695.7 (standards for prompt, fair and equitable settlements), §2695.8 (auto), §2695.9 (first-party residential/commercial property), §2695.11 (life & disability), §2695.12 (penalties). Official text via the CA Department of Insurance / Office of Administrative Law.
- **Public trail (where the golden set is mined) → CA DOI market-conduct examination reports** (searchable portal; reports posted from July 2001), which **explicitly identify alleged §790.03 violations and the insurer's corrective actions** — plus DOI bulletins/notices, Orders of the Commissioner, and legal opinions.

**Why California, and why one state.**

1. **The public trail is uniquely citation-shaped.** CA's published market-conduct exam reports map observed insurer conduct directly to the §790.03 / 10 CCR §2695 section it allegedly violated. That is exactly the `question → authoritative answer + cited subsection` shape the golden set needs (D5) — **the ground-truth citations are authored by the regulator, not reverse-engineered by us.** NY (Reg 64) and TX (Ch. 541/542) are strong corpora, but neither hands over a section-tagged enforcement trail this cleanly.
2. **The regs are unusually well-structured.** The deep Title/Chapter/Subchapter/Article/Section/subsection nesting of 10 CCR §2695 yields clean section-boundary splits and rich citation metadata, and the exact-term tokens (`§2695.7(b)(1)`) are precisely what hybrid dense+sparse retrieval (D3) is for. **This is the document structure T2's chunking strategy splits on** — D12 feeds T2.
3. **Clean public-domain provenance** with official full-text sources, satisfying the [corpus.md](docs/corpus.md) licensing constraint without touching the **© NAIC** Model Laws compilation.

**One state, not two (kept honest).** [corpus.md](docs/corpus.md) allowed one _or_ two; we take **one** for v1, per its own fallback ("narrow to one state's claims-handling regulations if the multi-state set gets noisy"). A single deep, internally-consistent corpus produces a cleaner golden set and a less-ambiguous before/after number (D5) than a broader-but-noisier two-state set. **New York is the designated second state** (Insurance Law Article 26 §2601 + Regulation 64 / 11 NYCRR 216 + DFS circular letters); adding it is **additive, not a rewrite** — same ingest → retrieve → eval harness, second corpus with its own golden cases. Deferred, not omitted.

## D13 — Chunking strategy: section-boundary-aware splitting + contextual prefix; numeric parameters deferred to error-analysis · DECIDED (strategy) — partially resolves T2 · 2026-06-04

The chunking **strategy** is recorded now, while the D12 corpus structure is in view; the **numbers** are deliberately not. D3 already locks the _technique_ (contextual chunking before embedding); D5's error-analysis-first rule means size/overlap are tuned from real retrieval failures, never guessed up front.

**Atomic unit = the statute/regulation subsection.** CA's law is natively a citation tree — Title → Chapter → Subchapter → Article → Section → subsection (e.g. `10 CCR §2695.7(b)(1)`; `Ins. Code §790.03(h)(3)`). Split on those boundaries:

- **Never split across a section boundary**, and prefer **subsection-level atoms** — the subsection is both the natural semantic unit _and_ the citation granularity the golden set scores against (D5), so the chunk atom and the eval ground-truth share a boundary (cleaner citation-span checking). An enumerated list (e.g. §790.03(h)(1)–(16)) splits per enumerated item.
- **Pack small adjacent subsections up to a target size; split oversized subsections within their section.** The target size, overlap, and packing threshold are the deferred numbers (→ D5).
- **Carry the full citation path as metadata on every chunk** (title / chapter / subchapter / article / section / subsection + source-doc version) — the section-level citation metadata mandated across ingest → retrieve → generate → eval, and exactly what citation-span checking (D5) verifies against.
- **Contextual prefix (D3) = the section's self-locating header.** Prepend the human-readable citation + section heading (e.g. _"10 CCR §2695.7 — Standards for Prompt, Fair and Equitable Settlements; subsection (b)(1):"_) before embedding, so a chunk retrieved in isolation still names its own law. This is the contextual-chunking step, grounded in the real CA headings.
- **Cross-references are preserved as text, not resolved at chunk time.** Statute/reg text routinely points elsewhere ("as defined in Section 2695.2"). Keep the reference tokens intact — sparse/BM25 (D3) matches them exactly, and _resolving_ a cross-reference is the agentic loop's job (cross-reference queries escalate to the full loop per the D3 gate), not the chunker's.

**Deferred to D5 (by design, not omission):** target chunk size, overlap, and the small-subsection packing threshold — set from error-analysis on the CA corpus, never borrowed from a non-legal benchmark (D5). So T2 is **strategy-resolved here, numbers-resolved at error-analysis.**

## D14 — Eval tooling + tracing backend: Promptfoo (CI eval gate) + Langfuse (OTel-native trace & score backend) · DECIDED (resolves T5) · 2026-06-04

T5 has two halves; they resolve to **two best-of-breed, open-source tools** rather than one platform, each matched to a hard constraint from the locked design.

**Eval runner / CI gate → Promptfoo** (`promptfoo` + the `promptfoo/promptfoo-action` GitHub Action).

- **Fits D8 + D5 without a Python split.** D8 requires evals to be in-package scripts exercising the _real_ pipeline, and D5's metrics are partly bespoke (citation-span checking exists in no generic framework). Promptfoo hosts both: the pipeline wires in as a **custom provider** (`file://full_rag_provider`), and faithfulness + citation-span checks live as **custom JavaScript assertions** (`type: 'javascript'` → `{pass, score, reason}`, verified against current docs). The `promptfoo.evaluate()` Node API keeps everything in the TypeScript single-package profile (D8) — no Ragas/DeepEval polyglot sidecar (which D8 flags as a "graduate to workspaces" trigger) and which wouldn't do citation-span checking anyway.
- **CI gate + headline number, not hand-rolled.** The GitHub Action runs the suite on `pull_request`, **blocks merges below threshold, and posts before/after comparisons** — exactly the D5 CI gate and the measured naive→full delta.
- **LLM-as-judge** (faithfulness) points its grader at Gemini (D11). The adversarial no-answer / **refusal** set (D5) is another assertion group, scored on refusal precision/recall separately from faithfulness.

**Tracing backend → Langfuse** (open-source, self-hostable; OTLP ingestion).

- **Speaks the dialect D9 emits.** D9 emits OTel GenAI spans via TanStack AI's `otelMiddleware`; Langfuse exposes a native **`POST /api/public/otel/v1/traces`** OTLP/HTTP endpoint, so spans land with no re-instrumentation. It honors **`OTEL_SEMCONV_STABILITY_OPT_IN=gen_ai_latest_experimental`** — the _same_ opt-in D7 mandates pinning — so the experimental-semconv risk is managed end-to-end (emit → ingest), not just on our side.
- **Vendor-neutral, no lock-in.** OSS + self-hostable keeps D7's vendor-neutral-OTel ethos; the OTLP path means swapping the backend later (Honeycomb / Grafana Tempo / Braintrust) is a config change, not a rewrite. Braintrust and LangSmith were considered but are more proprietary-SaaS-centric; Langfuse wins on OSS + OTel-native parity. Pairs with Cloudflare **AI Gateway** (D10), which adds its own request-level cost/latency analytics in front of Gemini.
- **Doubles as the score/dataset store.** Langfuse datasets + scores host the golden set and per-trace scores, so **error-analysis (D5) reviews traces in the same tool that stores the eval data**, and the **deferred online eval tier** (production traces → datasets → error analysis) layers on natively — additive, no new infra.

**Why two tools, not one (kept honest).** Langfuse _can_ run experiments and Braintrust _can_ ingest OTel, so a single-platform answer existed. The split is deliberate: Promptfoo gives the better **TypeScript CI-gate ergonomics** (custom provider/assertion + GitHub Action + PR diff); Langfuse gives the better **OTel-native, open-source trace+score backend** (and its experiment-runner examples are Python-first, so we don't lean on its TS experiment ergonomics for the gate). The only seam is the golden-set data — Promptfoo runs it in CI, Langfuse stores production scores — which is loose coupling, not lock-in. Both are OSS/self-hostable.

**Still open (tuning, not vendor):** the faithfulness-judge model/prompt, the CI pass/fail threshold (set from D5 error-analysis, not guessed up front), and Langfuse Cloud vs self-host. Finalized in the build, consistent with D5.

## D15 — Styling foundation + accessible component primitives: Tailwind CSS v4 (ratified) + Kobalte (`@kobalte/core`) · DECIDED · 2026-06-06

> **SUPERSEDED by D17 (2026-06-06).** The React pivot (D16) makes Kobalte (Solid-only) inapplicable. **Tailwind v4 survives** as the CSS foundation; the accessible-primitive layer becomes **shadcn/ui on Radix** (with a pre-approved Base UI escape hatch). The Tailwind-v4 evidence and the Workers SSR sharp-edge research below remain valid; the Kobalte-vs-Ark-UI-Solid adjudication is moot under React. Kept for the honest trail.

The scaffolder's _unexamined default_ promoted to an _examined_ decision, plus the accessible-component layer the dense workbench UI needs. The `@tanstack/cli create` flow bundles Tailwind v4 with **no opt-out flag** (D10), so an honest, graded decision log shouldn't let a CLI silently pick the frontend's CSS strategy. Evidence base: a deep-research report — [docs/research/2026-06-06-styling-foundation-and-component-primitives/report.md](docs/research/2026-06-06-styling-foundation-and-component-primitives/report.md).

**The pairing.**

- **CSS foundation → Tailwind CSS v4 (ratified, not replaced).** CSS-first config (`@import "tailwindcss"` + a `@theme` token block; no `tailwind.config.js`), wired via `@tailwindcss/vite`, **zero-runtime** (compiles to static CSS via the Oxide engine — the right shape for the fresh-V8-isolate-per-request edge runtime of D10). It is the documented default path for _both_ TanStack Start-on-Solid and Cloudflare Workers, and the **D10 spike already deployed it green**. The historically-scary Tailwind-v4-Vite-plugin vs. Vite-environment-API bug (`tailwindlabs/tailwindcss#18002`) is **closed** (PR #18970; the env was renamed to `ssr` in `TanStack/router#4167`) — the exact path the scaffolder configures.
- **Accessible primitives → Kobalte (`@kobalte/core`).** Unstyled, **Solid-native**, WAI-ARIA-conformant primitives — the Radix / React-Aria analogue for SolidJS. Ships every primitive this workbench needs, stable for ~a year: **Dialog** (answer-card focus), **Combobox + Listbox/Search** (citation picker / statute autocomplete), **NavigationMenu** (audit-trail nav), **ToggleGroup** (accept/reject diff control), Toast. Styled with Tailwind; `@kobalte/tailwindcss` maps its `data-*` states to `ui-expanded:*`-style modifiers.

**Why Kobalte over Ark UI Solid (the real contest, kept honest).** Ark UI Solid (`@ark-ui/solid@5.37.0`) is the strongest alternative and **beats Kobalte on release cadence** (8 days vs. ~11 months since `@kobalte/core@0.13.11`, 27 Jul 2025) and breadth (45+ components incl. TreeView/Splitter, which Kobalte lacks). It loses on the one axis this stack makes decisive: **abstraction in the cold path.** Ark UI is a Zag.js _state-machine_ library with a Solid _adapter_ (`@zag-js/solid`); Kobalte imports `solid-js` directly. That cross-framework `solid-js/web` adapter pattern has already produced a documented Cloudflare Workers SSR break (`TanStack/devtools#375` — `No matching export … for import "use"`); Kobalte ships nothing analogous. On Workers, **fewer moving parts on a pre-1.0 Solid target beats more components.** Tailwind v4 integration is also first-class on Kobalte (its plugin) where Ark UI relies on raw `data-[state=…]:` selectors. This matches the **D9/D10 philosophy: pin exact versions, minimize moving parts.**

**The honest risk (the line a reviewer will probe).** Kobalte's **release cadence has stalled** — no `@kobalte/core` release in ~11 months as of this decision — though the org is demonstrably alive (repo commits Mar 2026; sister project `solidbase` shipped Apr 2026). Best read: **feature-complete pending Solid 2.0, not abandoned.** Mitigant: the API surface we depend on (Combobox, Dialog, NavigationMenu) was already correct as of `0.13.5` (Aug 2024). If that read is wrong, the fallback below is cheap.

**Fallback + tripwires.**

- **Fallback:** swap the primitive layer to **Ark UI Solid without touching the CSS layer** — both consume Tailwind classes and emit `data-*` state attributes identically. **Not corvu as primary** — as of mid-2026 it still has no Combobox/Select/Listbox/Menu, which the citation picker requires.
- **Flip to Ark UI if:** Kobalte goes ≥ 18 months without a release **and** Solid 2.0 ships **and** Ark UI ships Solid 2.0 support first.
- **Flip CSS foundation to Panda CSS only if:** a second non-Tailwind consumer appears (marketing/docs site) needing cross-context token reuse. For one app, Panda's `codegen` step is overkill.

**Supplements (targeted, not a second framework).** Pull in **corvu's `solid-focus-trap` + `@corvu/resizable`** for the document/diff split-view (Kobalte has no Resizable) and any custom overlay Kobalte doesn't cover.

**Operational pins / sharp edges (carry into the scaffold task).**

- Pin `@kobalte/core@0.13.11`, `@tailwindcss/vite >= 4.1.0`; choose a known-good `@tanstack/solid-start` patch and **avoid the `v1.132.x` window** where the CF-vite-plugin bug `TanStack/router#5291` was active; **force ESM resolution** in Vite to dodge `TanStack/router#6806` (CJS hydration crash on Workers); **gate AI Devtools behind `import.meta.env.DEV`** (the `#375` break). Verify `vite preview` + `wrangler deploy` round-trip before writing feature code.
- **Dense-component maintainability** (the utility-soup concern): centralize tokens in `@theme`; extract dense JSX into Solid components (e.g. `<CitationCard>`) so utility strings are written once; manage card/diff state variants with `cva` / `tailwind-variants`; use **one CSS Module for the diff line-gutter math** where utilities fight algorithmic styling. (`cva` / `tailwind-variants` are inferred from common Tailwind practice — Solid-compatible, but verify the import surface at scaffold time.)

**Scaffold-verified · 2026-06-06.** The scaffold landed on Start-on-Solid + Cloudflare Workers (`@tanstack/cli create`, exact deps pinned per D9: `@tanstack/solid-start@1.168.24` — past the `#5291` `v1.132.x` window — `vite@8.0.16`, `typescript@6.0.3`, `wrangler@4.98.0`, `tailwindcss@4.3.0`). **Correction to the plugin note above:** `@kobalte/tailwindcss@0.9.0` is **Tailwind v3-only** (`peerDependencies: { tailwindcss: '^3.3.3' }`), so it is **not installed** — under Tailwind v4 we style Kobalte's `data-*` states with native arbitrary variants (`data-[expanded]:`, `data-[highlighted]:`, `data-[disabled]:`) instead of the `ui-*` modifiers. **Only `@kobalte/core@0.13.11` is added.** Verified on a live SSR render: a Kobalte `Button` server-rendered through workerd with the v4 `data-[disabled]:` variant applied and TanStack Start's `s:"success",ssr:!0` markers present — so the D15 fallback's premise (Kobalte carries no `solid-js/web` adapter-pattern SSR break, unlike the Ark UI `#375` class) holds on real hardware. `pnpm build` + `tsc --noEmit` + lint all green. **Live deploy round-trip confirmed** (closes the research Stage-0 gate): `wrangler deploy` → `https://insurance-compliance-copilot.edshav.workers.dev`, HTTP 200, worker startup 19 ms, genuine edge SSR (production server HTML carries the rendered Kobalte `<button>` + `s:"success",ssr:!0`).

**Reject ledger.** vanilla-extract (Node-only `chalk` dep pulls `os`/`tty` into the Workers bundle — `vanilla-extract#756`); UnoCSS (lateral to Tailwind v4, less momentum, no decisive win); CSS Modules as the _foundation_ (right as an escape hatch, not the base); solid-aria (dormant since ~2022, README still says "not ready for production"); hand-rolled primitives (re-implementing ARIA combobox / focus-trap is the credibility hit an a11y-first build is meant to avoid).

## D16 — Framework pivot: TanStack Start on **React** (supersedes the Solid target of D9) · DECIDED · 2026-06-06

The app moves from **TanStack Start (SolidJS)** to **TanStack Start (React)** (`@tanstack/react-start` + `@tanstack/react-router`). This **invokes D9's own pre-declared fallback** — _"if Start-on-Solid or `@tanstack/ai-solid` proves unstable during the build, the fallback is TanStack Start + React"_ — promoting it from a contingency to the chosen path. The **TanStack AI** half of D9 stands; only the client framework and its hook layer change (`@tanstack/ai-solid` → `@tanstack/ai-react`).

**Why pivot (kept honest).**

1. **UI ecosystem maturity.** The Solid accessible-primitive layer is thin and slowing: D15's own pick (Kobalte) had no core release in ~11 months and is Solid-only. React opens the mature, actively-maintained field this dense workbench needs — Radix/shadcn, Base UI (1.x stable), React Aria — adjudicated in D17.
2. **The AI client is more mature on React.** `@tanstack/ai-react` is the primary, most-exercised TanStack AI adapter; `@tanstack/ai-solid` was the younger sibling flagged as a churn risk in D9. The pivot _reduces_ the very maturity risk D9 was hedging.
3. **Cloudflare's documented happy-path is React.** D10 already noted the official Cloudflare TanStack-Start guide's entrypoint is React-flavored (`@tanstack/react-start/server-entry`); React puts the app on the supported path rather than off it.
4. **Agent-UI optionality returns.** React restores AG-UI / CopilotKit as _options_ (D6's original surface) — though D17 still chooses TanStack AI streaming for now and keeps CopilotKit as a future drop-in.

**The cost (honest).** The green Solid scaffold (commit `057426a`) and the D15 Kobalte integration are **discarded**; the app must be re-scaffolded on React. This is real rework, accepted deliberately: the retrieval/evals core (D3/D5) is framework-independent and untouched, so the loss is confined to the thin UI shell — exactly the layer D9 said to keep thin for this reason. **This entry is a docs-only decision record; the code migration is a separate, pending task** — the scaffold _on disk_ remains Solid until then.

**Unchanged by this pivot:** D1–D8, D10 (host), D11 (providers), D12 (corpus), D13 (chunking), D14 (eval/trace tooling). **Changed:** D9 (framework half → here), D15 (→ D17).

## D17 — UI foundation (React): Tailwind v4 + shadcn/ui (Radix, Base-UI escape hatch) + TanStack AI streaming surface · DECIDED (supersedes D15) · 2026-06-06

The React-side answer to the question D15 asked for Solid — CSS foundation + accessible component layer + agent↔user surface. Evidence base: a deep-research report — [docs/research/2026-06-06-react-ui-foundation/report.md](docs/research/2026-06-06-react-ui-foundation/report.md) (run from [the prompt alongside it](docs/research/2026-06-06-react-ui-foundation/prompt.md)).

**The stack.**

- **CSS foundation → Tailwind CSS v4** (`@tailwindcss/vite`, zero-runtime Oxide engine). Chosen over **Panda CSS** (the strong second place) on the project's "minimize moving parts" guardrail: Panda's typed `recipes` are a real ergonomic win for slot-heavy components, but its `styled-system` codegen is an extra cold-path build artifact not worth it at 4–6 styled components. Token centralization lives in Tailwind v4's `@theme` block.
- **Component layer → the shadcn/ui copy-in pattern on the unified `radix-ui` primitive**, not a batteries-included library. For a credibility-graded build, owning the component code means the ARIA wiring is visible in our own repo (no library-upgrade magic between us and APG conformance), and the primitive layer stays swappable.
- **Pre-approved escape hatch → Base UI.** shadcn CLI v4 (Mar 2026) added `--base` (`shadcn init/add --base base-ui`), so the Radix → **Base UI** swap is officially supported per-component **without re-skinning** — this neutralizes the decision's biggest risk (below).
- **Agent↔user surface → TanStack AI's typed SSE streaming** (`@tanstack/ai` + `@tanstack/ai-react` + headless `@tanstack/ai-react-ui`), with the generative-UI cards and HITL diff hand-built on the shadcn/Radix set. **Not CopilotKit** (next paragraph).

**Why TanStack AI streaming over CopilotKit (the consequential call).** CopilotKit is genuinely strong (prebuilt chat UI, generative-UI + HITL primitives, AG-UI stewardship), but for _this exact stack_: (1) its `CopilotRuntime` is **Node-shaped** with an **open** Cloudflare incompatibility — issue **#2355** (open since Aug 2025), a `pino` redact failure on `workerd` — exactly the edge-runtime defect class the hard filters forbid; (2) adopting its runtime would seat a second Node-shaped event loop in front of `workerd` and effectively **wrap the SDK**, brushing against D9's "don't silently swap the AI SDK" constraint; (3) **the wire is already AG-UI** — TanStack AI ships full bidirectional AG-UI 0.0.52 compliance, so choosing TanStack-streaming-now and CopilotKit-UI-later costs **zero** protocol change. CopilotKit stays a **future drop-in**, not a current dependency — the honest revisiting of D6/D9's AG-UI retirement.

**Component map (workbench surface → primitive).** Streaming citation card + inline `§` citations: hand-built `<CitationCard>` off `useChat()` (typed discriminated-union over stream chunks). Statute autocomplete: shadcn **Combobox** (Radix), swap to Base UI Combobox via `--base` if AT review flags SR announcements. Document/diff split: **`react-resizable-panels`** + a `<DiffPane>` CSS Module for the gutter math. HITL accept/reject: hand-built control off `tool_call` events, decision POSTed through a server function (survives V8-isolate teardown). Audit trail: shadcn **NavigationMenu**. Dialog / Tooltip / ToggleGroup: shadcn (Radix). Toast: **`sonner`** (shadcn's current toast). Variants: **`cva` + `tailwind-merge`** (the Panda-codegen-free route).

**Named risks + mitigations.**

- **Radix release velocity has slowed** under WorkOS stewardship (community-consensus signal, not a hard metric), and the unified `radix-ui` package lags the individual `@radix-ui/react-*` packages (issue **#3854**, open). _Mitigation:_ the shadcn `--base base-ui` escape hatch (Base UI is 1.x-stable, MUI-team-staffed); pin individual `@radix-ui/react-*` where audit-cleanliness matters.
- **`§` (U+00A7) in streamed SSR** — TanStack Router **#6223** (open): streamed SSR can split a multi-byte UTF-8 char across chunks → `U+FFFD` + hydration mismatch. Our citations are full of `§`. _Mitigation:_ render the section symbol via CSS `content: "\00a7"` or static substitution; re-verify if the UI is ever localized.
- **Other TanStack-Start-on-Workers sharp edges to carry into the scaffold:** CJS-hydration crash **#6806** (force ESM resolution via `@cloudflare/vite-plugin` `viteEnvironment: { name: 'ssr' }`); CF bindings empty in top-level SSR **#3468 / #5208** (read bindings in `createServerFn` via `request.context.cloudflare.env`; don't top-level `import "cloudflare:workers"`); ensure `@tanstack/react-start` ≥ 1.149 (memory-leak #5734 fixed).
- **`@tanstack/ai-react-ui` maturity** is _inferred_, not verified component-by-component; **`react-resizable-panels`** Node-dep-freeness is _unverified_. _Mitigation:_ hand-build on `useChat` if a headless primitive is missing; cross-check the resizable bundle before pinning.

**Fallback (second-place coherent stack):** **Panda CSS + Park UI (Ark UI primitives) + TanStack AI streaming** — a ~1-day swap (Panda init, `cva` → `defineRecipe`, re-`add` from Park UI); routes / server functions / AI / a11y semantics unchanged. Third place ("batteries-included"): **HeroUI v3 (React Aria + Tailwind v4) + TanStack AI**.

**Tripwires (flip conditions).**

- **CSS → Panda** when > ~12 styled components share variant taxonomies _and_ `cva` definitions are being copy-pasted across 3+ files.
- **Primitive → Base UI** on any of: a Radix Combobox SR bug on the reviewer's AT; real #3854 install drift; Radix > 6 months without a substantive release. (Per-component `--base base-ui`; styled wrappers unchanged.)
- **Primitive → React Aria** only if the a11y grade turns on i18n / RTL / multi-calendar (higher cost: hooks-first, re-wrap the styled components).
- **Agent surface → CopilotKit** only when **all** of: #2355 closes with a workerd fix on `main`; tool count > ~6 and `useChat` boilerplate dominates; the prebuilt chat UI is judged worth the second framework concept. (Wire is already AG-UI 0.0.52 — mechanical swap.)

**Still open (tuning, not vendor):** the exact dependency pins (the report carries a Day-1 pinned set), and whether the diff renderer is Monaco-diff or a simple inline renderer — both settled at scaffold time, consistent with the error-analysis-first discipline.

---

## D18 — React re-scaffold landed (executes D16/D17, replacing the Solid build `057426a`) · DONE · 2026-06-06

The pending re-scaffold flagged in D16 is done — the app on disk is now **TanStack Start (React)** on Cloudflare Workers, a verified-green bare hello-world.

**How.** Generated via `@tanstack/cli create --framework React --deployment cloudflare --package-manager pnpm --toolchain eslint --add-ons shadcn,tanstack-query --no-examples`, then merged into the single-package repo root (D8). The Solid build was removed **surgically** (overwrite-in-place of code/config; all docs, `.gitignore`, `.prettierignore`, `prettier.config.js` preserved) rather than `git revert`-ed — `057426a` is not the tip, so a revert would have collided with the later React doc commits and undone the `.gitignore` modernization.

**Stack realized.** `@tanstack/react-start` 1.168.24 + `@tanstack/react-router` 1.170.15 + React 19.2.7; Tailwind v4 (4.3.0) + shadcn/ui (new-york / zinc) on the unified `radix-ui` (1.5.0) primitive — the Base-UI escape hatch stays available via `shadcn --base`; TanStack Query wired through `@tanstack/react-router-ssr-query` 1.167.1 (parity with the prior Solid `solid-router-ssr-query`). The D17 **TanStack AI** surface is deferred to M3 — the CLI `ai` add-on was deliberately **not** taken (it scaffolds a generic chat UI on a non-Gemini backend; the agent surface is built deliberately per D17/D11).

**Hardening (replicated from the Solid scaffold).** Exact-pinned every dep (D9 — no `^`/`latest`); `vite.config.ts` plugin order `devtools → cloudflare({ viteEnvironment: { name: 'ssr' } }) → tailwindcss → tanstackStart → react` (the #6806 ESM-resolution mitigation); strict `tsconfig` (`react-jsx` + full no-unused/strict set); `@tanstack/eslint-config` + the same rule customizations; `wrangler.jsonc` with the React server-entry, `nodejs_compat`, `observability`, and deferred AI/Hyperdrive binding comments; `onlyBuiltDependencies` incl. `workerd`/`unrs-resolver`; `typecheck` + `cf-types` scripts. The bespoke "island/lagoon" starter theme the CLI injected into `styles.css` was trimmed to the shadcn token set.

**Verified green.** `pnpm run build` (client + SSR worker bundle), `pnpm run typecheck`, `pnpm run lint`, and a live `pnpm dev` SSR smoke — a shadcn/Radix `Button` server-rendered through `workerd` with Tailwind v4 classes and TanStack Start's `s:"success",ssr:!0` hydration markers.

**Closes / supersedes.** Settles D17's "exact dependency pins" open item (pins now in `package.json` + `pnpm-lock.yaml`); retires the on-disk-Solid caveat in D16. Decided knobs: toolchain = **ESLint + Prettier** (not Biome); add-ons = **`shadcn` + `tanstack-query`**. The `§`/#6223 and #3468/#5208 binding-access edges remain feature-time concerns (M1+), as noted in D17.

---

## D19 — Linter: Oxlint replaces ESLint (Prettier + markdownlint-cli2 retained — formatter half reversed by D20) · DECIDED · 2026-06-07

The `lint` step of the canonical `pnpm check` gate is now **Oxlint** (`oxc` 1.68.0), replacing **ESLint 9 + `@tanstack/eslint-config`**. Prettier (formatting) and `markdownlint-cli2` (Markdown lint) are **retained** — this is a linter swap, not a formatter swap.

**Why.** Speed and dependency surface. Removing `eslint` + `@tanstack/eslint-config` dropped **115 transitive packages**; Oxlint is a single Rust binary that lints the tree in milliseconds. The gate's _shape_ is unchanged (`typecheck + lint + format:check + lint:md + test`), so the "clean local `pnpm check` ⇒ clean CI" property (Lefthook pre-push + CI both run it verbatim) holds.

**Make-or-break, verified first.** The D8 import-boundary guard is a custom `no-restricted-imports` rule using the **`regex`** matcher (not `group` — gitignore-style `group` silently drops `#/*` patterns). Oxlint's docs only show `group`, so support was **empirically spiked** before committing: Oxlint flags a deep `#/shared/citation` import and allows the public `#/shared` surface. It ports cleanly.

**Parity.** `@tanstack/eslint-config` is ~90% ESLint-core + typescript-eslint **correctness** rules, all natively reimplemented by Oxlint. Only three were genuinely **type-aware** (`no-unnecessary-condition`, `no-for-in-array`, `no-unnecessary-type-assertion`); that class is already covered by the `tsc --noEmit` gate, and the config notably never enabled `no-floating-promises` (no async-safety regression). Oxlint runs the full existing `src/` (39 files) clean with zero churn. Type-aware Oxlint (`--type-aware` via `tsgolint`) is available as a future upgrade if error-analysis later wants those three rules back.

**Config.** [.oxlintrc.json](.oxlintrc.json) — plugins `typescript`/`unicorn`/`import`/`react`, `correctness` category as `error`, generated `src/routeTree.gen.ts` ignored, and the D8 boundary rule scoped to a `src/**` override. `lint` → `oxlint`; `format` → `oxlint --fix` then Prettier (formatter has the final say on style); Lefthook pre-commit mirrors that order. **Verified green:** `pnpm check` passes (typecheck, oxlint, `prettier --check`, markdownlint 20 files / 0 errors, 68 tests).

**Supersedes / defers.** Supersedes the ESLint half of D18's "toolchain = ESLint + Prettier" knob. **Oxfmt is _not_ adopted** — it is pre-1.0 and formats no Markdown/CSS/YAML, which Prettier here must (CSS tokens in `styles.css`, the docs-as-deliverable Markdown, YAML config); Prettier stays. Revisit Oxfmt post-1.0 as an additive, separately-scored decision.

> **Reversed by D20 (same day).** The bolded claim above — "Oxfmt formats no Markdown/CSS/YAML" — was wrong, based on stale information. Oxfmt has **full** Markdown / CSS / SCSS / LESS / YAML / TOML / JSON support per the [compatibility matrix](https://oxc.rs/compatibility.html). D20 adopts Oxfmt and removes Prettier **and** markdownlint-cli2, reaching the original 2-tool target.

---

## D20 — Formatter: Oxfmt replaces Prettier; Markdown linting dropped from the gate · DECIDED · 2026-06-07

The `format` / `format:check` steps now run **Oxfmt** (`oxc` 0.53.0), replacing **Prettier**. **markdownlint-cli2 is removed** from the project and the `lint:md` gate step is gone. The lint+format toolchain is now exactly two Rust binaries — **Oxlint + Oxfmt** — the target from the original proposal.

**Reverses D19's formatter call.** D19 kept Prettier on the premise that Oxfmt "formats no Markdown/CSS/YAML." That was stale; the compatibility matrix confirms full support for JS/TS/CSS/SCSS/LESS/JSON/JSONC/YAML/TOML/Markdown/GraphQL. Lesson logged: verify tool capabilities against current docs before deciding (the project's own `find-docs` rule).

**Near-zero churn.** `oxfmt --check` agreed with the existing Prettier output on **105 of 106** files — only the freshly-generated `.oxfmtrc.json` needed normalizing; not one tracked source/doc file was reformatted. Config migrated with `oxfmt --migrate prettier` (carried `semi:false` / `singleQuote` / `trailingComma:all`, and pinned `printWidth:80` to match Prettier's effective default rather than Oxfmt's 100).

**Markdown trade-off (deliberate).** Oxfmt _formats_ Markdown but nothing _lints_ it now (Oxlint has no Markdown rules). Dropping markdownlint's rule coverage (fenced-code languages, heading semantics) was an explicit choice for the 2-tool target. markdownlint is now **fully retired** — the project dep, the `lint:md` gate step, the `.markdownlint-cli2.jsonc` config, **and** the editor-time global `PostToolUse` hook in `~/.claude/settings.json` are all removed (the hook and config were initially kept, then dropped once we confirmed Oxfmt covers Markdown formatting and the linting was unwanted). Markdown is formatted by Oxfmt and linted nowhere.

**Generator coupling (the non-obvious part).** The corpus generators depend on the formatter _as a library_ to keep committed JSON artifacts a fixed point under the format gate; removing Prettier broke `tsc` immediately. [src/ingest/write-json.ts](src/ingest/write-json.ts) was rewired from Prettier's `format`/`resolveConfig` to Oxfmt's `format()` Node API. Two gotchas: (1) the Node API does **not** auto-resolve `.oxfmtrc.json` (its default `printWidth` is 100; the gate uses 80), so `write-json` reads the rc explicitly — single source of truth; (2) Oxfmt's `objectWrap: "preserve"` re-wraps purely by width only when fed **compact** `JSON.stringify(value)`, so that (not the 2-space form) is the input. **Verified:** regenerate corpus + chunks → zero git diff, `oxfmt --check` a no-op on all 33 artifacts.

**Stability.** Oxfmt is pre-1.0 (0.53.0; XML/SVG "planned for 1.0"). Accepted because every file type this repo uses is full-support, and the dep is **exact-pinned** (`0.53.0`) so upgrades are deliberate, reviewed bumps.

**Verified green.** `pnpm check` passes: typecheck, `oxlint`, `oxfmt --check` (105 files), 68 tests. Net dependency effect across D19+D20: removed `eslint` + `@tanstack/eslint-config` (115 transitive pkgs) + `prettier` + `markdownlint-cli2`; added `oxlint` + `oxfmt`.

## D21 — Test container runtime portability: Ryuk disabled locally via CI-gated vitest config · DECIDED · 2026-06-08

> **Superseded by D22 (same day).** The local runtime moved from rootless Podman to **Colima** (real `dockerd`), so the CI-gated Ryuk-disable line below was removed and local now runs Ryuk enabled exactly like CI. Kept verbatim as historical context — the Podman-era reasoning and the `credsStore` root cause that surfaced it.

The `src/retrieval` integration suites use Testcontainers (`@testcontainers/postgresql`) to spin up an ephemeral `pgvector/pgvector:pg17`. The local container runtime is **rootless Podman** (no Docker Desktop); CI runs on **Docker** (`ubuntu-latest`). Testcontainers' **Ryuk** — a privileged sidecar that reaps leftover containers if the test process is killed mid-run — **can't start under rootless Podman** (observed: `Log stream ended and message "/.*Started.*/" was not received`), so it must be disabled for local runs.

**Decision.** Disable Ryuk in [vitest.config.ts](vitest.config.ts), **CI-gated** — `env: { TESTCONTAINERS_RYUK_DISABLED: process.env.CI ? '' : 'true' }`. Local runs (Podman) skip the reaper; CI (Docker, where GitHub Actions sets `CI=true`) keeps it **enabled** as the authoritative container-cleanup gate.

**Reverses an informal convention.** The var was previously kept _off_ the repo ("committed code stays runtime-agnostic") and supplied per run on the command line — so every local `pnpm check` and `git push` (the Lefthook pre-push hook runs `pnpm check`) needed a `TESTCONTAINERS_RYUK_DISABLED=true` prefix or hung 120s. That convention lived only in a session memory note, never here. Codifying it CI-gated removes the friction without weakening CI: Ryuk-disabled is a no-op risk on ephemeral runners (torn down post-job) and the suites already `await container.stop()` in `afterAll`.

**Separately surfaced (orthogonal cleanup):** the _blocker_ that exposed this was a stale `"credsStore": "desktop"` in `~/.docker/config.json` — a Docker Desktop uninstall leftover. Testcontainers tried to spawn the now-missing `docker-credential-desktop` helper and every suite crashed in `beforeAll` with `spawn docker-credential-desktop ENOENT`. Fixed by removing that one line; independent of the Ryuk ergonomics above.

**Verified green.** Plain `pnpm test` (no prefix) → 20 files / 90 tests pass locally on Podman.

## D22 — Local container runtime → Colima (real `dockerd`); test setup standardized on Docker semantics (supersedes D21) · DECIDED · 2026-06-08

Replaces rootless Podman with **Colima** (a Lima VM running upstream `dockerd`) as the local container runtime for the `src/retrieval` Testcontainers suites, and removes D21's Ryuk gating line — Colima runs Ryuk natively, so **local now matches CI exactly** (Ryuk enabled, no env vars, no prefixes). `vitest.config.ts` reverts to a plain `test` block.

**Why.** D21 worked but left two standing frictions: local ≠ CI (Ryuk disabled locally), and a rootless-Podman assumption baked into the committed config. A real Docker engine erases both — the gate runs identically everywhere and the config carries no runtime-specific branch.

**The load-bearing detail — Testcontainers ignores docker contexts.** Testcontainers-node v12 has **no** docker-context support (verified by reading its `container-runtime` strategies; discovery order is `tc.host` → `DOCKER_HOST`/`~/.testcontainers.properties` → `/var/run/docker.sock` → rootless paths). The `docker` CLI follows Colima's `colima` context, but Testcontainers probes `/var/run/docker.sock` directly — so "standardize on Docker semantics" here means literally pinning the standard socket: `/var/run/docker.sock` → `~/.colima/default/docker.sock`. That also keeps Ryuk's socket bind-mount valid with **zero** `TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE` (Testcontainers mounts `/var/run/docker.sock`, which is dockerd's real socket inside the VM); every alternative — `DOCKER_HOST` or a `~/.testcontainers.properties` `docker.host` — would require that override, and it can only be an env var, not a config-file entry. The clean path is the symlink.

**Cutover (one-time).** `brew install colima docker`; remove the standalone (`com.redhat.podman`) + brew Podman installs and `podman-mac-helper`'s privileged launchd daemon (it owned `/var/run/docker.sock` and would recreate the Podman link); `colima start`; `sudo ln -sf ~/.colima/default/docker.sock /var/run/docker.sock`. Do **not** remove the `lima` formula / `podman.lima` — Colima depends on Lima.

**Verified green.** Plain `pnpm check` (no env prefix, Ryuk enabled) → 20 files / 90 tests; the `testcontainers/ryuk` reaper observed starting and self-reaping on Colima.

**D21 kept** as historical context (the Podman-era reasoning + the `credsStore: desktop` `ENOENT` root cause), per the decision-log principle of preserving why a workaround existed and why it became obsolete.

## D23 — M2 answer-card surface: thick server view-model + env.AI binding adapters · DECIDED · 2026-06-11

**Decision.** The M2 answer card ("cited passage + source links + impact view") renders a **server-assembled view-model**, not client-joined pipeline internals:

- **`AnswerCardPayload` is the generative-UI contract.** `POST /api/answer` runs the gate-aware M1 pipeline in-Worker and assembles claims joined to their evidence passages (full text + official `sourceUrl`), impact rows, and route metadata (`path`, signals, iterations) into one typed payload; components are purely presentational. In M3 the streaming agent emits this same shape as a tool-call result — a transport swap, zero component rework. The MCP slice reuses the same assembly.
- **In-Worker inference goes through `env.AI` _binding_ adapters** (`BindingEmbedder`/`BindingReranker`/`BindingGenerator`/`BindingLoopReasoner`) behind a minimal structural `AiRunner` seam — co-located per D11, no account-wide API token as a deploy secret. Prompts, JSON schemas, and parsers are single-sourced with the REST `WorkersAi*` classes, which remain the CLI path. `FAKE_AI=1` (`.dev.vars`) swaps in the deterministic fakes for offline dev.
- **Impact view = bidirectional citation-prefix matching** (claim citations ↔ register rows' `controllingCitations`; precision `exact` / `claim-narrower` / `claim-broader`), computed server-side over the committed seed register, conflict rows first. Register persistence stays deferred to the first write (the HITL-diff slice), per the slice-1 design.
- **Two additive M1 extensions:** `CitedPassage.sourceUrl` and `AgenticResult.passages` — the exact evidence set the generator saw, which the card renders and M3 faithfulness evals must score against (never a re-retrieval).
- **Non-streamed render is accepted for M2.** The complex path's seconds-long latency is surfaced honestly in the loading state; it is exactly what the M3 TanStack AI streaming surface (D17) improves.

**Rejected.** Thin-server/client-join (matching logic would ship to the browser and be duplicated by the MCP slice); `createServerFn` RPC (the file-route handler is the repo's proven Worker pattern, and a plain HTTP route is curl-able and MCP-shareable); register persistence now (rework risk — the diff/audit slices own the write schema).

## D24 — M2 HITL diff surface: server-grounded propose, stateless decide, register persistence · DECIDED · 2026-06-11

**Decision.** The "flagged clause → minimal diff → human accept/reject → write" centerpiece (D6, killer-action steps 3–5) ships as two plain Worker routes plus the first persisted state. Design doc: [2026-06-11-m2-hitl-diff-design.md](docs/superpowers/specs/2026-06-11-m2-hitl-diff-design.md).

- **The proposal is server-grounded.** `POST /api/propose { artifactId, rowId }` loads the conflict row from Postgres and fetches its controlling-law text **by structured citation** from the indexed chunks (`chunksByCitation` — exact bidirectional-prefix lookup, the `matchImpact` rule; no retrieval fuzziness, no client-supplied evidence). The LLM (`BindingDiffProposer`/`FakeDiffProposer` behind a `DiffProposer` seam, the D23 adapter pattern) authors **only** `{ revisedClauseText, rationale }`; the structured `ClauseDiff` — before-state, the human-approved `conforms` after-status, the row's own citations — is assembled deterministically. Parseable-but-unusable output (unchanged / empty / overlong) is a **first-class `no_proposal`**, the propose analog of the refusal card; operational failures throw.
- **The decision is a stateless round-trip with optimistic concurrency.** `POST /api/decide` re-validates the returned `ClauseDiff` (zod, `#/artifact`) and applies accepts as one conditional `UPDATE … WHERE clause_text = before AND status = before` — the before-state the human reviewed **is** the concurrency token. Stale proposal and double-accept → 409, nothing written; reject → nothing written. Accepting carries `conflict → conforms` atomically with the text edit — the slice-1 invalidation rule's "new, human-approved status" arm, rendered in the diff card so the reviewer approves both knowingly.
- **Register persistence lands here (the first write), in the existing store layer.** `003_register.sql` + `register-store.ts` beside `chunk-store.ts` (pg runtime stays quarantined behind the one `#/retrieval` barrel routes dynamically import; the pure schemas stay in `#/artifact`). `pnpm run seed:register` is idempotent and **never clobbers** an accepted edit (`ON CONFLICT DO NOTHING`). `/api/answer` now reads the register from the DB — an accepted diff is visible in the next answer's impact view — and an unseeded register fails loudly with the fix in the log, never a silent fallback to the bundled fixture.

**Rejected.** Client-posted evidence passages (trust + coupling — and MCP would re-trust them later); a proposals table + decide-by-id (duplicates what the slice-4 audit record will store; the before-state check gives the integrity without a second write schema designed ahead of audit); auto-flipping status on accept without rendering it (would smuggle a conformance judgment past the human).

**Caveat (accepted for the demo tier).** With no auth anywhere (M3 hardening), a crafted "proposal" could be self-accepted via `/api/decide`; the slice-4 audit record is the accountability tier, and signing/persisting proposals server-side remains the hardening option if it is ever needed.

## D25 — M2 audit record: append-only trail, atomic with the write · DECIDED · 2026-06-12

**Decision.** Every HITL decision (D6, killer-action step 6) is recorded in an append-only `audit_records` table. Design doc: [2026-06-12-m2-audit-record-design.md](docs/superpowers/specs/2026-06-12-m2-audit-record-design.md).

- **Recorded atomically with the write.** `recordDecision` runs the accept's before-state-conditioned UPDATE and the audit INSERT in **one transaction** — a mutated register always carries exactly one audit row, or nothing is written (stale/missing roll back with no audit row). Reject is one append-only INSERT, the register untouched. Recorded outcomes are accept-that-applied + every reject; a stale (409) / missing (404) accept writes nothing.
- **The decided diff is stored whole as `jsonb`** and re-validated through `clauseDiffSchema` on read (the slice-1 "loud, never silent" rule on the trail). No flattened columns and no denormalized register fields: identity is `(artifact_id, row_id)`, the register is the source of truth, ordering is `created_at DESC`. FK'd only to `register_artifacts` — history outlives a mutated/removed row.
- **`POST /api/decide` returns the new entry** (the UI prepends it, no refetch); **`GET /api/audit?artifactId&rowId`** serves the per-row trail; a **Decision history** disclosure renders under each conflict row beside ProposeFix.
- **`actor` is a reserved bare nullable column**, inserted NULL and unprojected — irrecoverable later, so the column exists before the decisions it will describe; wired through schema/API/UI when M3 auth lands, no migration.

**Rejected.** A separate post-write audit INSERT from the route (a crash between the UPDATE and the INSERT would leave a mutated register with no audit row — the wrong failure mode for a compliance trail); flattened diff columns (a `ClauseDiff` field would force a table migration; the audit table is never queried by a diff's internals); a denormalized `clause_ref` (immutable here → recoverable by join; pure duplication + a source-of-truth trap); threading `actor` through the API while it is always null (premature — but the column is irrecoverable later, so it is reserved now).

## D26 — M2 MCP tool exposure: stateless fetch-native endpoint, read+propose tools, domain-contract boundary · DECIDED · 2026-06-12

**Decision.** The copilot's read + propose capabilities are exposed as MCP tools at a single remotely-reachable `POST /api/mcp`, reusing the existing pipeline/assembly behind shared services — **the one standardized agent↔tool protocol** (D4). Design doc: [2026-06-12-m2-mcp-tool-exposure-design.md](docs/superpowers/specs/2026-06-12-m2-mcp-tool-exposure-design.md).

- **Stateless, fetch-native transport on the stable SDK.** `@modelcontextprotocol/sdk@1.29.0`'s `WebStandardStreamableHTTPServerTransport` is a `Request → Response` handler that runs natively on `workerd` — no session store, no Durable Object, no Node-shim, no alpha. Input validation is wired to `CfWorkerJsonSchemaValidator` (`@cfworker/json-schema`, eval-free) so zod-4 arg schemas validate on the edge without the default AJV `new Function`/eval path `workerd` blocks. The SDK is dynamically imported inside the handler (the `/api/answer` discipline; worker-only modules never evaluate in the route tree at import time). Verified manually: a workerd `tools/call` smoke (the load-bearing check — validation runs on call, not list) returns clean, and the in-memory client tests drive the same wiring under Node.
- **Read + propose surface, no write tool — HITL is structural.** Four tools: `ask_compliance_question` (the gate-aware answer pipeline + register impact), `get_compliance_register` (rows + status; defaults the artifactId to the seeded demo register), `propose_clause_fix` (server-grounded `ClauseDiff` for a conflict row), `get_audit_trail` (the per-row decision history). There is deliberately **no decide/write tool**: the accept/reject stays a human action in the workbench (D6), so the protocol cannot mutate the register. Request-state failures (unknown row, not-in-conflict, law-unindexed, unseeded register) map to `isError` tool results; `no_proposal` is a non-error outcome (the propose analog of refusal); operational failures throw to a generic JSON-RPC error.
- **Service extraction + a domain-contract boundary.** The per-route orchestration (env → adapters → pool → pipeline → assemble) is extracted into `src/server/` application services (`runAnswer`/`readRegister`/`proposeForRow`/`readAudit`, env reads folded into one `serviceEnv`) consumed by **both** the routes and the MCP tools — the existing `/api/answer,propose,audit` routes are refactored onto them, byte-compatibly. Services return protocol-neutral domain contracts (`AnswerResult`/`ProposalResult` in `#/workbench`); the routes project them to the card view-models (`AnswerCardPayload`/`DiffCardPayload`, the word-diff added route-side by `toDiffCard`), and MCP serializes the domain result as `structuredContent` + a readable text summary. **MCP never depends on the card view-models** — the M3 streaming agent emits the same domain shapes.
- **Reads are tools, not resources; no `outputSchema` yet** — both deferred-additive: a resource mirror and per-tool output schemas layer on without a rewrite when an MCP client needs them. Reuses the existing `AI` + `HYPERDRIVE` bindings — no new wrangler binding.

**Rejected.** A write/decide tool (would let the protocol bypass the human accept — structurally violates D6; the trust boundary is the point); a hand-rolled JSON-RPC endpoint (re-implements the schema/validation/transport the SDK already ships, and drifts from the spec); Cloudflare's `McpAgent`/Durable-Object stateful path (a stateless fetch handler is sufficient for read+propose and avoids the DO dependency); duplicating the route pipeline inside the tools (the service extraction is what keeps routes and MCP from diverging). **Caveat (carried from D24):** no auth anywhere — the demo-tier accountability tier is the audit trail; auth is M3 hardening. The Gemini provider-routed consumer of these tools (D9/D11) is M3.

## D27 — M3 observability: hand-instrumented OTel→Langfuse tracing, CF rate limiting, centralized error contract · DECIDED · 2026-06-13

**Decision.** Layer 4's production request-path hardening lands as a `src/observability/` domain folder hand-instrumenting the answer/propose pipeline with span-based OpenTelemetry GenAI tracing exported to Langfuse, plus two cross-cutting operational concerns (a centralized error contract and Cloudflare's native rate limiter). Design spec: [2026-06-13-m3-observability-rate-limit-error-handling-design.md](docs/superpowers/specs/2026-06-13-m3-observability-rate-limit-error-handling-design.md); plan: [2026-06-13-m3-observability-rate-limit-error-handling.md](docs/superpowers/plans/2026-06-13-m3-observability-rate-limit-error-handling.md). Span catalog + env config: [docs/observability.md](docs/observability.md).

- **Hand-instrument now; `otelMiddleware` is additive later (D9/D17 lineage).** D7/D9 planned the span hierarchy as "largely SDK-provided" by TanStack AI's `otelMiddleware` wrapping `chat()` — but TanStack AI is not installed (it is the _next_ roadmap line, deferred in D17), and the pipeline runs on hand-built Workers-AI binding adapters with no `chat()` to wrap. So the spans are built with `@opentelemetry/api`. This is consistent with D9 ("the custom work is the dedicated retriever/reranker spans"); right now _all_ the spans are custom, and `otelMiddleware` slots in **around** them when TanStack AI lands — its generic `execute_tool(retrieve)`/`chat` spans nest over the domain spans (which carry the chunk-ids/scores the SDK spans never will), reconciling by removing one now-duplicated parent open, a localized edit. No span is deleted.
- **`@microlabs/otel-cf-workers` `instrument()` at the worker entry — not a hand-rolled provider.** It solves the two Workers-specific problems a manual provider would re-solve: **flush via `waitUntil`** after the `Response` (isolates suspend on return — unflushed spans are dropped) and an **AsyncLocalStorage-backed context manager** (`nodejs_compat`) so `trace.getActiveSpan()` works across `await` boundaries without threading a context object through every pipeline function. It also provides the root `fetch` span. Swapping the exporter (e.g. away from Langfuse) is a config change.
- **The barrel split mirrors the D11 `src/evals` precedent.** `#/observability`'s public surface (`index.ts`) is **`@opentelemetry/api`-only** — safe in workerd, the node CLIs, and tree-shaken from the client. `instrument.ts` (otel-cf-workers + the OTLP exporter) and `worker-entry.ts` are **worker-only and NOT in the barrel**; `worker-entry.ts` imports `instrument.ts` relatively, and the import-boundary lint rule forbids anyone else reaching them. `@opentelemetry/api` never reaches the client anyway (the workbench imports the pipeline type-only).
- **Fork A — `src/retrieval` may import the tracing API (the `#/observability` barrel), a permitted cross-cutting leaf (like a logger).** D7 and the architecture already require "retriever spans carrying chunk id / score / version"; those attributes are only available _inside_ retrieval orchestration, so the decorator-only alternative (Fork B) cannot honor the locked requirement — the project's own architecture predetermines A. This yields **three surgical retrieval-domain spans**: `classify_complexity` ([`orchestrate.ts`](src/retrieval/loop/orchestrate.ts), the gate), `retrieve` ([`retrieve.ts`](src/retrieval/retrieve/retrieve.ts), chunk-metadata as parallel primitive arrays), `verify_claims` ([`generate.ts`](src/retrieval/generate/generate.ts)). All per-model `gen_ai.*` spans (`embed_*`, `rerank`, `generate`, `plan`/`assess`) come from `Traced*` adapter decorators wired at the composition root (type-only `#/retrieval` import); `invoke_agent`/`propose_clause_fix` parents open in `#/server`. `gen_ai.usage.*` is **intentionally not captured** — `RawGeneration` drops the Workers AI usage block, so no cost is fabricated; `gen_ai.response.refused` is the honest substitute. Attribute keys are centralized in `semconv.ts`.
- **The custom worker entry ships via `wrangler.jsonc`'s `main`, not `tanstackStart({ server.entry })`.** That vite-plugin option is a **silent no-op** on this `@cloudflare/vite-plugin` + TanStack Start stack — the cloudflare plugin resolves the Worker entry from `main`. So `main` points at [`src/observability/worker-entry.ts`](src/observability/worker-entry.ts) (verified by inspecting the built `dist/server/index.js` for the `instrument(...)` wrapper). The entry lives under `src/observability/` to avoid the `#/server` alias collision a `src/server.ts` would cause. Recorded explicitly so the no-op finding is not rediscovered.
- **One error contract: `runApiRoute` centralizes rate-limit + domain→HTTP-status mapping + span error recording, preserving the `{ error }` wire shape.** Services keep their outcome unions for expected request states; the consolidation maps their codes to status in **one** place (`validation→400`, `not_found→404`, `conflict→409`, `unprocessable→422`, `rate_limited→429`, `internal→500`). Only _unexpected_ throws hit the generic safe 500 — logging a structured `{ traceId, spanId, route, error }` line for `wrangler tail` ↔ Langfuse correlation (ids from the total, never-throwing `activeTraceId()`/`activeSpanId()`), recording the error on the span, and leaking no stack/creds.
- **Cloudflare native rate limiting — two endpoint-scoped limiters, no-op locally.** `AI_RATE_LIMITER` (20/60 s) for the model-bound routes (`/api/answer`, `/api/propose`, `/api/mcp`); `API_RATE_LIMITER` (120/60 s) for the cheap reads + the decide write (`/api/audit`, `/api/retrieve`, `/api/decide`). Keyed `${route}:${ip}`. The binding is **absent in `wrangler dev`**, so enforcement no-ops (allows) locally and when unconfigured. The MCP limiter is **endpoint-scoped, not tool-scoped** (per-tool budgets deferred). Limits are tunable starting points.
- **Sampling = 100% (deferred head/tail sampling).** v1 keeps the library's export-all default — full traces make error-analysis (D5/D14) complete on a low-traffic single-corpus demo; sampling is a config-only drop-in in `resolveTelemetryConfig` when traffic justifies it. `OTEL_SEMCONV_STABILITY_OPT_IN` is set in `wrangler.jsonc` vars **defensively**: standard OTel tooling reads it, but otel-cf-workers does not, and `semconv.ts` pins the `gen_ai.*` names directly — it is forward-compat / standard-tooling alignment, not an active runtime switch.

**Rejected / deferred.** A hand-rolled OTel provider (would re-solve the `waitUntil` flush + ALS context propagation otel-cf-workers already ships); the `tanstackStart({ server.entry })` lever (a verified no-op on this stack); capturing `gen_ai.usage.*` (the binding's usage block is dropped upstream — faking cost is worse than its absence); per-tool MCP rate budgets, head/tail sampling, `otelMiddleware` adoption, route auth, guardrail spans, an online eval tier, and `pg`/Hyperdrive DB-query spans (the `pg` driver uses `cloudflare:sockets`, not `fetch`, so otel-cf-workers doesn't auto-instrument it; the `retrieve` domain span already captures retrieval timing) — all additive, deferred not omitted. **Live Langfuse capture is not done in-session:** OTLP is wired + unit-tested with an in-memory exporter; a real project is a documented deploy-time smoke (creds in Cloudflare secrets), keeping the deterministic eval gate secret-free and offline. **Known dev-mode issue:** the first `pnpm dev` request can trigger a Vite re-optimization that makes otel-cf-workers throw `Config is undefined` until the dev server is restarted (production builds unaffected; a future `optimizeDeps.include` would make it deterministic).

## D28 — Agent↔user streaming: hand-built step-event SSE (refines D17) · DECIDED · 2026-06-13

The M3 streaming surface (deferred from M1 in D17). D17 named `@tanstack/ai` +
`useChat()` + token streaming; this refines that for the surface we actually have.

**What streams.** Pipeline **step events** (route → plan → retrieve → assess → generate →
verify), then the verified card whole — **not** raw answer tokens. The pipeline is
verify-then-emit: `generateAnswer` returns structured claims, then a deterministic
guard drops the unsupported ones. Token streaming would show ungrounded text and
retract it — the inverse of the refuse-guard ethos. D17's own phrasing ("typed
discriminated-union over stream chunks") already points at structured events.

**Transport.** A hand-built fetch-native SSE `ReadableStream` over a new
`POST /api/answer/stream`; **no** `@tanstack/ai*` dependency. `runAnswer` grows an
optional `onStep` emitter; the JSON `/api/answer` route and the MCP
`ask_compliance_question` tool are byte-for-byte unchanged. D17 explicitly permits
this ("hand-build on `useChat` if a headless primitive is missing"). `useChat` is
**deferred**: it models a multi-turn token chat, but this surface is single-shot +
verify-then-emit.

**Invariants.** The wire is **forward-compatible** — consumers must ignore unknown
event types, so a future event can't break an old client. The span↔step-event
coupling is **one-way**: spans stay the observability source of truth; step events
are a user-facing projection emitted _inside_ span scopes, never instrumentation
primitives. The stream's terminal contract: exactly one of `done` (success, after
`card`) or `error` (failure, before `card`); EOF without either is a truncation.

**AG-UI.** The protocol intentionally mirrors AG-UI concepts (step lifecycle over
SSE), reducing future migration cost, but **no compatibility claim is made** until
verified against AG-UI documentation — a prerequisite only if a `@tanstack/ai`
adoption is ever taken up (CopilotKit drop-in tripwire, D17). `@tanstack/ai` +
`@tanstack/ai-react` stay the deferred path; AsyncIterable orchestration is deferred
until a second in-process consumer appears.

## D29 — M4 live deploy: AI Gateway fronts the Workers AI binding (refines D10/D11) · DECIDED · 2026-06-14

The first M4 slice — a live, verifiable Cloudflare Workers URL with AI Gateway in front of
the model calls. D10/D11 framed AI Gateway as sitting _in front of Gemini_ (the full
agentic loop). But **Gemini is deferred**: the entire live pipeline (embed · rerank ·
generate · loop reasoning · diff proposal) runs on the co-located **Workers AI binding**
(`env.AI`). So "wire AI Gateway" cannot mean "route Gemini" yet. This slice routes the
**Workers AI binding** through the gateway now — real request caching, usage/cost
analytics, logging, and retries over the calls the deploy actually makes — and **preserves
Gemini routing as the deferred target** for when the full loop lands.

**Shape.** One `withGateway(ai, id)` decorator on the existing `AiRunner` seam
(`src/retrieval/ai-binding.ts`), injecting `{ gateway: { id } }` into `env.AI.run()`'s third
arg. Applied once in `src/server/adapters.ts` (a `resolveAi` helper) — the five `Binding*`
adapters and their call sites are untouched, and the decorator composes _under_ the existing
`Traced*` decorators (span hierarchy unchanged). The decorator **merges** rather than
overwrites, so future caller options survive; the forced `id` is applied last.

**No-op when unconfigured.** `AI_GATEWAY_ID` empty (local dev, the offline eval gate, CI) →
the decorator is not applied and the binding is called directly — matching the Langfuse
exporter and the rate limiter: every hardening seam degrades to a no-op when its config is
absent.

**Verification.** The gateway-**enabled** path is verified live: `POST /api/answer` → 200
against the current prod Supabase (reached over an **IPv4 Session-Pooler** Hyperdrive config —
the Transaction pooler on `:6543` is IPv6-only and Hyperdrive is IPv4-only, which surfaced as
origin-connection hangs until the config was repointed to `:5432`), with the binding's
embed/rerank/generate calls visible in the `icc` AI Gateway dashboard. The live answers
currently come back as first-class _refusals_ (still 200) — the generator over-refuses
(returns zero claims); that is a separate generation-quality issue tracked for M3, not a
routing/deploy failure. The gateway-**disabled** (no-op) path is the long-running prior
production behavior, unit-tested, and was additionally deployed once as a live diagnostic —
it behaved identically, confirming the gateway is orthogonal to the request path.

**Mechanics (verified 2026-06-14).** Binding routing is the third arg to `env.AI.run`. There
is **no `wrangler ai-gateway` command** — the gateway is created in the dashboard (or the
REST API). **"Authenticated Gateway" is ON** (an earlier draft of this decision wrongly said
it must be off): the `env.AI` binding authenticates **implicitly** — it runs inside the
account, so the gateway verifies ownership without a `cf-aig-authorization` header — so binding
calls work token-free _while the public REST endpoint stays locked_ (confirmed live, and per
Cloudflare support). The `cf-aig-authorization` token only gates the REST/HTTP path, which the
binding never uses. The gateway slug is `icc`.

**Rejected / deferred.** Routing Gemini (Gemini itself deferred); per-call
`skipCache`/`cacheTtl`/`metadata` tuning (the seam type ships as `{ id }` only — widening is
trivial); a second no-op prod deploy (ceremony); a CI/CD deploy job (deploy stays the manual
`pnpm run deploy`); a custom domain (the `*.workers.dev` URL is the deliverable). The
Langfuse live-trace smoke remains its own documented deploy-time step (D27), unchanged.

---

## First-build-task resolutions (current-docs pass)

The T-items below were the open decisions for the first build task. **All are now resolved or strategy-resolved** (D9–D14); the table is kept as the resolution ledger. The only residuals are **tuning** values (embedding dimension, chunk size/overlap, reranker delta, judge prompt, CI threshold) that D5's error-analysis-first discipline _requires_ be set from real traces, not guessed up front — those are flagged inline, not left open.

| #      | Decision                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **T1** | LLM model + embedding model   | **RESOLVED (D11):** two-provider topology — **Gemini Pro** (full loop, via AI Gateway) + co-located **Workers AI** cheap path (`env.AI`). Embedding model is a **D5 bake-off**: `gemini-embedding-001` vs co-located `@cf/baai/bge-m3` — chosen by error-analysis (re-embed is rewrite-class), not up front. Remaining: tier per path, cheap-path model, embedding dim.                                                                     |
| **T2** | Chunking parameters           | **STRATEGY RESOLVED (D13):** section-boundary-aware splitting (subsection atoms on CA's citation tree) + contextual prefix + full citation-path metadata; cross-refs preserved as text. **Numbers** (chunk size / overlap / packing threshold) deferred to **D5 error-analysis** by design.                                                                                                                                                 |
| **T3** | Reranker                      | **Candidate resolved (D11):** co-located Workers AI `@cf/baai/bge-reranker-base` via `env.AI` (zero egress) — still earned by the D5 eval check vs Cohere/Voyage. Budget its _incremental_ contribution honestly (a small delta on top of contextual + hybrid).                                                                                                                                                                             |
| **T4** | Copilot UI framework          | **RESOLVED (D9), then REVISED (D16/D17):** framework pivoted to **TanStack Start (React)** + `@tanstack/ai-react`; UI is **Tailwind v4 + shadcn/ui (Radix, Base-UI escape hatch)** with the **TanStack AI streaming** agent surface. CopilotKit no longer rejected on a no-client basis (React restores it) but **deferred** behind its open `workerd` bug (#2355); AG-UI preserved as a future drop-in via TanStack AI's AG-UI compliance. |
| **T5** | Eval tooling + tracing vendor | **RESOLVED (D14):** eval runner/CI gate → **Promptfoo** (custom provider = real pipeline, custom JS assertions = faithfulness + citation-span check, `promptfoo-action` = CI gate + PR before/after). Tracing backend → **Langfuse** (OSS; native OTLP GenAI ingestion of D9's `otelMiddleware` spans; honors `OTEL_SEMCONV_STABILITY_OPT_IN`; doubles as score/dataset store). Emission was already resolved in D9.                        |
| **T6** | Corpus: state selection       | **RESOLVED (D12):** **California, single state** — UCSPA **§790.03(h)** + Fair Claims Settlement Practices Regs **10 CCR §2695**; golden set mined from CA DOI **market-conduct exam reports** (they cite §790.03 violations directly). NY is the deferred second state (additive). Feeds T2. See [docs/corpus.md](docs/corpus.md).                                                                                                         |

---

## Deferred — intentionally not in the first version

These are additive (they layer onto the core without a rewrite) and are documented here as deliberate scope, not omissions:

- **Online / production eval tier + feedback flywheel** — production traces → datasets → error analysis → eval improvements. The offline golden-set + CI gate is the core; the online tier consumes the traces already being emitted.
- **Guardrail spans** — surfacing the refuse-if-unsupported guard as an explicit guardrail span.
- **Context / memory management** — not warranted for a single-corpus citation-grounded app at this stage.
- **Semantic caching** — a production cost/latency optimization, not a demo necessity. (Cloudflare **AI Gateway** (D10) already provides request caching + usage analytics, so this layers on as largely a config concern rather than new infra.)
- **A2A (agent-to-agent)** — no agent delegation in scope.
- **Citation-extraction library (eyecite-ts) for answer-side verification** — the citation-span check (D5/D14) and cross-reference resolution (D3) both need to _extract_ citations from arbitrary prose (the model's generated answer; references buried in statute text like "as defined in Section 2695.2"). That is the **inverse** of M1's bespoke `formatCitation`/`parseCitation`, which _generate/parse_ a closed controlled vocabulary (two instruments, a known section list) and rightly stay hand-rolled — a 50M-citation extraction engine can't beat a 4-line formatter over an enum, and the M1 `parseCitation` only round-trip-checks strings we emit ourselves. For the **extraction** side, **eyecite-ts** / `@beshkenadze/eyecite` (TypeScript ports of Free Law Project's `eyecite`, which powers CourtListener / Caselaw Access Project) is the candidate over hand-rolled regex. Deferred to M2 and **pending validation** (statute/reg citation coverage vs. its case-law focus, maintenance cadence, Workers-bundle fitness). Earmarked here so the build-vs-buy choice resurfaces at citation-verification time rather than being silently re-implemented.

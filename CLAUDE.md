# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Status: M2 in progress — review workbench

**Live progress tracker: the [README roadmap](README.md#roadmap) milestone checklist is the single source of truth — read it for slice-level status; don't duplicate that status here.** As of 2026-06-11, M1's retrieval backend is complete (`src/ingest`, `src/shared`, `src/retrieval/` — ingest → contextual chunking → embed + BM25 → hybrid retrieve → rerank → generate-with-citations → refuse guard, behind the agentic loop + complexity gate). M2's first two slices have landed: the **compliance-artifact schema** (`src/artifact`, `acmeRegister` seed) and the **answer-card surface** — `POST /api/answer` (gate-aware M1 pipeline in-Worker over `env.AI` **binding** adapters: `BindingEmbedder`/`BindingReranker`/`BindingGenerator`/`BindingLoopReasoner` behind an `AiRunner` seam; `FAKE_AI=1` in `.dev.vars` for offline dev), `src/workbench` (payload assembly, `matchImpact` citation-prefix matching, `AnswerCardPayload` types), `src/components/workbench` (presentational React components — the first jsdom component tests), and the workbench page at `/`. **M2's next slice is the HITL diff surface.** The app sits on a verified-green **TanStack Start (React)** scaffold on Cloudflare Workers (framework pivoted Solid→React, D16/D17; React re-scaffold landed D18, superseding the Solid build at commit `057426a`). The TanStack AI surface (D17) is deferred to M3. The architecture and framework decisions are locked up front (D1–D23); residual values are **tuning** (embedding dimension, chunk size/overlap, reranker delta, judge prompt, CI threshold) deliberately deferred to D5 error-analysis. Use the `find-docs` skill for any library/SDK/API question rather than relying on training data.

### Commands (pnpm; `pnpm deploy` is reserved — use `pnpm run deploy`)

- `pnpm dev` — local dev server on :3000 (Vite + `@cloudflare/vite-plugin` → workerd; SSR). Set `FAKE_AI=1` in `.dev.vars` to run the `/api/answer` route on the offline deterministic fake adapters (no Workers AI creds needed).
- `pnpm run build` — production build (client + SSR worker bundle to `dist/`). Auto-generates `src/routeTree.gen.ts`.
- **`pnpm check`** — the canonical validation gate: `typecheck + lint + format:check + test`. The Lefthook pre-push hook and CI's `checks` job both run it **verbatim** (`pnpm install` installs the hooks), so a clean local `pnpm check` ⇒ clean CI — with one edge: the pre-push hook **skips** a brand-new branch's _first_ push (Lefthook can't compute the push range with no remote ref yet), so CI is the gate there; every later push to a tracked branch runs `pnpm check` locally. Run it before claiming work is done. The pipeline lives in `package.json`, never duplicated in YAML. CI runs this same `checks` job plus a deploy-readiness `build` and nothing else — see the README "Continuous integration" section.
- `pnpm run typecheck` — `tsc --noEmit`.
- `pnpm run lint` / `pnpm run format` — Oxlint (`.oxlintrc.json`; `correctness` + the D8 import-boundary rule) / `oxlint --fix` then Oxfmt (`.oxfmtrc.json`). The lint+format toolchain is now two Rust binaries: Oxlint replaced ESLint (**D19**); Oxfmt replaced Prettier **and** markdownlint-cli2 (**D20**). Oxfmt formats Markdown/CSS/YAML/JSON, but Markdown is no longer lint-gated. Note: `src/ingest/write-json.ts` calls Oxfmt's `format()` API (reading `.oxfmtrc.json`) so regenerated JSON artifacts stay a fixed point under `oxfmt --check`.
- `pnpm test` — Vitest (`@testing-library/react`, jsdom). Ingest + shared + retrieval + workbench unit/validation tests exist; jsdom component tests for the answer-card surface live in `src/components/workbench` (each opts into jsdom via a `// @vitest-environment jsdom` pragma). Also: `pnpm run validate:corpus`, `pnpm run validate:chunks`, `pnpm run parse:corpus`, `pnpm run chunk:corpus`.
- `pnpm run db:migrate` — apply unapplied `src/retrieval/store/migrations/*.sql` to Postgres (each in a transaction, tracked in `schema_migrations`, idempotent). `pnpm run index:corpus` — embed the committed CA chunks and upsert facts + vectors into the pgvector + FTS store. These are the retrieval embed+index slice's entry points; `index:corpus` uses the Workers AI embedder and needs `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN`, or `EMBEDDER=fake` for a deterministic offline run. `pnpm run retrieve:query "<question>"` — run the cheap-path hybrid retrieve (embed query → dense+sparse → RRF fuse → rerank) over the already-indexed store and print ranked hits with their source citation; `EMBEDDER=fake RERANKER=fake` runs fully offline (deterministic, no creds), or set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI embedder + `@cf/baai/bge-reranker-base` reranker. `pnpm run answer:query "<question>"` runs the cheap-path retrieve → generate-with-citations → refuse-guard over the indexed store and prints the cited answer or a refusal; `EMBEDDER=fake RERANKER=fake GENERATOR=fake` runs fully offline, or set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI generator (`@cf/meta/llama-3.1-8b-instruct` by default). The pipeline is now gate-aware — `answer:query` routes cheap vs. the agentic loop automatically and prints the chosen path; add `LOOP_REASONER=fake` to the offline env set.
- `pnpm run deploy` — `build` then `wrangler deploy`.
- `pnpm run cf-types` — regenerate the typed Cloudflare `env` after editing `wrangler.jsonc` bindings.

### Layout

`src/routes/` (file-based routing; `__root.tsx` is the document shell), `src/router.tsx` (TanStack Router + `setupRouterSsrQueryIntegration`), `src/styles.css` (Tailwind v4 `@import` + `@theme` tokens + the shadcn new-york/zinc token set), `src/components/ui/` + `src/lib/utils.ts` (`cn`) + `components.json` (shadcn copy-in; aliased via `#/*` → `./src/*`), `src/integrations/tanstack-query/` (QueryClient provider + devtools). Config: `vite.config.ts` (plugin order: `devtools → cloudflare → tailwindcss → tanstackStart → react`), `wrangler.jsonc` (React server-entry; bindings added per-feature — AI/Hyperdrive land in M1's retrieval-core slices). D8 domain folders: `src/ingest` (parse → normalize → contextual-prefix → chunker → validators) and `src/shared` (Zod schemas: corpus, chunk, citation) exist; `src/retrieval` exists (`embedder/`, `store/`, `reranker/`, `retrieve/`, `generate/`, `loop/`); `src/artifact` exists (compliance-register schema + `acmeRegister` seed); `src/workbench` exists (`AnswerCardPayload` types, `assemblePayload`, `matchImpact`); `src/components/workbench` exists alongside `src/components/ui/` (presentational answer-card components, first jsdom component tests); `src/agent`, `src/evals`, `src/observability` don't exist yet — create them as their slices begin, with the import-boundary lint rule.

## What this is

A citation-grounded regulatory-compliance copilot over public-domain US insurance law. One linked system, two surfaces: a **RAG + evals backend** over state insurance statutes/regs, and an **agent-native review workbench** where the agent proposes a human-approved **diff to a structured compliance artifact**. The centerpiece loop: _question → cited law → grounded answer → flagged clause → minimal diff → human approval → audit trail._

## Architecture — four layers

Detail in [docs/architecture.md](docs/architecture.md); rationale in [DECISIONS.md](DECISIONS.md).

1. **Retrieval** — ingest → contextual chunking → embed + BM25 index → hybrid retrieve (dense + sparse, RRF fusion) → rerank → generate with section-level citations → refuse-if-unsupported guard, all wrapped in an **agentic retrieval loop** (retrieval-as-a-tool: decide what/when to retrieve, rewrite the query, self-check sufficiency).
2. **Evals** — offline golden Q&A set scored for faithfulness + citation accuracy, CI-gated. The credibility anchor of the whole project. See [docs/evals.md](docs/evals.md).
3. **Agent / Copilot UI** — generative-UI answer cards + HITL accept/reject of a diff. Tools exposed via **MCP**; agent↔user surface via **TanStack AI's typed SSE streaming** (AG-UI deferred as a future drop-in — see [DECISIONS.md](DECISIONS.md) D9, revisited in D17).
4. **Observability** — span-based tracing over OpenTelemetry GenAI semantic conventions (`invoke_agent → chat → execute_tool`, plus dedicated retriever/reranker spans).

## Hard constraints — do not violate without updating DECISIONS.md

These are locked decisions. Treat them as load-bearing; if a change would break one, surface it and update the decision log rather than silently diverging.

- **Build the retrieval pipeline in its full shape from the start — never ship a naive `chunk → embed → top-k` core.** Retrofitting contextual chunking, a BM25 index, and the retrieval-as-a-tool loop onto a shipped naive core is effectively a rewrite (re-embedding, new index, restructured retrieval). This is the one shape locked up front for exactly this reason (D3).
- **Single tool-calling agent — not a multi-agent system.** The orchestration that matters is the agentic _retrieval_ loop, not agent-to-agent delegation. Multi-_protocol_ (MCP for tools + TanStack AI's SSE streaming for the agent↔user surface), not multi-_agent_ (D4). AG-UI is deferred as a future drop-in (D9; revisited in D17 — TanStack AI is AG-UI-compliant, so CopilotKit can drop in later at zero wire cost); MCP remains the one standardized protocol. A2A is deferred.
- **Human-in-the-loop is the default, not an option.** Any change-proposing action lands as a diff on a _structured artifact_ (a register row, a schedule field — not loose prose) and requires explicit accept/reject before anything is written. Record the change, its citations, and the accept/reject as an audit trail.
- **The refuse-if-unsupported guard is a centerpiece.** When retrieval doesn't support an answer, refuse rather than guess. It gets its own adversarial no-answer eval set, scored separately from faithfulness.
- **Gate the agentic retrieval path by query complexity** so single-clause lookups don't pay the 3–10× token/latency cost of the full loop. **Rule:** single-clause / single-entity → cheap path (one hybrid retrieve + rerank, no loop, no rewrite); multi-clause / cross-reference / sufficiency-uncertain → full loop. The loop and query rewriting are both behind the gate; a lightweight TF-IDF/SVM router suffices (D3).
- **GraphRAG is rejected for this corpus** — the evidence didn't hold up; hybrid dense+sparse covers the exact-term matching statute/section tokens need. Don't reintroduce it without new evidence.

## Corpus licensing trap (read before touching ingestion)

- **Use state-enacted statutes/regulations** (e.g. a state's Unfair Claims Settlement Practices Act + claims-handling regs). These are **public domain** under the edicts-of-government doctrine. Source from official state-legislature text or established public-law mirrors.
- **Do NOT use the NAIC Model Laws compilation** — it is copyrighted ("© NAIC"). A state's _enacted_ version of substantially the same content is public domain; a private body's compilation/annotation is not. See [docs/corpus.md](docs/corpus.md).
- Carry **section-level citation metadata** (title / chapter / section / subsection) through ingestion so every retrieved chunk and generated citation can name its exact source.

## Eval discipline

- **Error-analysis first.** Run the naive pipeline, review 20–50 real traces, cluster failure modes by hand (wrong passage? right passage wrong citation? hallucinated subsection? should-have-refused?), _then_ build metrics and the golden set from what actually fails. Don't start from a generic metric checklist.
- **The headline before/after number must be measured on the insurance corpus** — never borrowed from vendor benchmarks. Commonly-cited contextual-retrieval lift figures come from non-legal corpora and are directional only.
- **Keep retrieval evals and generation evals separable** so a regression points at the layer that broke.
- **Citation accuracy is scored via citation-span checking** — the cited span must actually exist in the source and support the claim, not just be well-formed.
- **Exclude numeric reserve/calculation questions** from the scored set — sentence-level faithfulness is unreliable on raw numbers.
- Every failure surfaced by error-analysis becomes a **stored regression case** in the golden set.

## Planned tech stack

TanStack Start (React) + TypeScript · UI: **Tailwind v4 + shadcn/ui** (Radix primitives, Base-UI escape hatch) (D17) · LLM via **TanStack AI** (provider-agnostic open source AI SDK) → **Gemini** (Pro for the full agentic loop) + co-located **Cloudflare Workers AI** (cheap path + candidate embeddings/rerank) · Postgres + pgvector (Supabase, reached from Workers via Hyperdrive) · hybrid retrieval (dense + BM25 via Postgres FTS, RRF, rerank) · MCP + TanStack AI streaming · OpenTelemetry GenAI tracing (via TanStack AI `otelMiddleware`) → **Langfuse** (OTLP backend + score/dataset store) · evals via **Promptfoo** (CI gate; custom provider = real pipeline, custom JS assertions) · CI on GitHub Actions, deploy on **Cloudflare Workers** (+ AI Gateway). Corpus: **California** claims-handling law (Ins. Code §790.03 + 10 CCR §2695). All T-decisions are now resolved in [DECISIONS.md](DECISIONS.md): T4→D9 (framework pivoted Solid→React in D16/D17), T1/T3→D10/D11, T6→D12, T2(strategy)→D13, T5→D14; residual tuning is deferred to D5 error-analysis.

## Conventions

- **[DECISIONS.md](DECISIONS.md) is a living, graded deliverable.** When you make or resolve an architectural/framework decision, record it there with its status (DECIDED / TBD / DEFERRED) — including things deliberately _not_ built. Keep it honest.
- **Deferred items are deliberate scope, not omissions** (online eval tier, guardrail spans, context/memory management, semantic caching, A2A). They're additive — they layer on without a rewrite. Don't pull them into the first version without a reason.

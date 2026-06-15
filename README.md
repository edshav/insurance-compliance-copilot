# Insurance Compliance Copilot

A citation-grounded regulatory-compliance copilot over public-domain US insurance law. Ask a claims-handling or policy question, get an answer grounded in **cited statute/regulation passages** — and, for change-proposing actions, a **human-approved diff** to a structured compliance artifact.

> **Status:** architecture **and the full framework stack are locked** ([DECISIONS.md](DECISIONS.md), D1–D29), on a verified-green **TanStack Start (React)** scaffold on Cloudflare Workers. **M1 (retrieval backend), M2 (review workbench), and M3 (evals + hardening) are complete** — the compliance-artifact schema, the generative-UI answer cards, the **HITL diff propose + accept/reject surface**, an **append-only audit trail of each decision**, **MCP tool exposure** (four read+propose tools at `POST /api/mcp`), the error-analysis pass, the golden set, the faithfulness/citation metrics, the Promptfoo CI gate (with a **measured naive→full delta** — retrieval citation MRR +0.26), the SSE streaming surface, the over-refusal fix, and the **observability + hardening** slice (hand-instrumented OTel GenAI spans → Langfuse OTLP behind config, a centralized `runApiRoute` error contract, and Cloudflare-native rate limiting, all no-op when unconfigured) have all landed. **M4 (deploy + writeup) is wrapping up** — the live URL is up and the architecture diagram, eval-results writeup, and [demo walkthrough](docs/demo.md) have landed. See the [Roadmap](#roadmap) for live slice-level progress. **Live:** <https://copilot.edshav.com> — the Workers AI binding routed through the authenticated `icc` AI Gateway (D29); live questions return cited answer cards, with out-of-scope questions correctly refused (measured quality in the eval gate above).

📓 **[Engineering journal](JOURNAL.md)** — a diagnosis-first log of the significant issues hit during the build (outages, gotchas, tooling traps, dead ends). The companion to [DECISIONS.md](DECISIONS.md): that records _what_ was chosen; the journal records _what broke_ and _what it taught_.

## The core workflow

A compliance reviewer asks a question against the controlling regulations and gets a cited answer plus a reviewable, human-approved change:

> _"Does our denial-letter SOP meet the claims-handling response-timeline requirements in California's Fair Claims Settlement Practices Regulations (10 CCR §2695)?"_

1. **Retrieve** the controlling statute/regulation passages.
2. **Answer**, grounded in those passages with section-level citations — or **refuse** if retrieval doesn't support an answer.
3. **Locate** the SOP/policy clause that conflicts.
4. **Propose a minimal diff** to that clause to bring it into conformance with the cited regulation.
5. **Require human accept/reject** before anything is written.
6. **Record** the decision and its citations as an audit trail.

That loop — _question → cited law → grounded answer → flagged clause → minimal diff → human approval → audit trail_ — is the centerpiece. Everything else (retrieval quality, eval rigor, observability) exists to make it trustworthy.

```mermaid
sequenceDiagram
    actor R as Reviewer
    participant UI as Workbench UI
    participant P as Retrieval pipeline
    participant DB as Register (Postgres)
    participant A as Audit trail

    R->>UI: Ask compliance question
    UI->>P: Retrieve controlling passages
    P-->>UI: Cited answer, or refuse if unsupported
    UI-->>R: Answer card (citations + impact view)
    R->>UI: Propose fix on a conflict row
    UI->>P: Fetch controlling law by citation
    P-->>UI: Minimal grounded diff (conflict to conforms)
    UI-->>R: Diff card for accept / reject
    R->>UI: Accept (or reject)
    UI->>DB: Before-state-checked write (409 if stale)
    UI->>A: Append decision + citations
    A-->>R: Decision history (newest first)
```

▶ **See the [demo walkthrough](docs/demo.md)** — this loop running on the live deployment, screenshot by screenshot (cited answer card → provenance → HITL diff → accept → audit trail, plus the refuse guard and the complexity gate).

## What it is

Compliance reviewers at an insurer have to answer "does this procedure conform to the regulation, and if not, what's the minimal change?" against a body of statutes and regulations that is large, cross-referential, and unforgiving about citations. This copilot does two things, as **one linked system with two surfaces**:

1. **A RAG + evals backend** over state-enacted insurance statutes and claims-handling regulations — every answer is grounded in retrieved passages with section-level citations, and the system **refuses when retrieval doesn't support an answer**.
2. **An agent-native review workbench** on top — generative-UI answer cards (cited passage + source links + an impact view), and for change-proposing actions, the agent proposes a **diff to a structured artifact** (a clause→controlling-statute compliance register, a policy schedule, or an SOP) that a human must **accept or reject** before anything is written.

The credibility anchor is the **eval harness**, not the chat UI: a golden Q&A set built from real regulator material, scored for faithfulness and citation accuracy, with a measured before/after delta and a CI gate.

## Architecture at a glance

Four layers — see [docs/architecture.md](docs/architecture.md) for detail.

```mermaid
flowchart TB
    corpus["Regulatory corpus<br/>CA Ins. Code §790.03 + 10 CCR §2695"]

    subgraph L1["① Retrieval"]
        direction TB
        ingest["Ingest · section-aware split<br/>· contextual chunking"]
        index["Index · embed → pgvector<br/>+ BM25 / Postgres FTS"]
        retrieve["Hybrid retrieve · dense + sparse<br/>· RRF fuse → rerank"]
        generate["Generate w/ section citations<br/>· refuse-if-unsupported guard"]
        ingest --> index --> retrieve --> generate
        generate -.->|"agentic loop, gated by complexity"| retrieve
    end

    corpus --> ingest

    subgraph L2["② Evals"]
        gate["Golden Q&A → faithfulness +<br/>citation accuracy → CI gate<br/>· error-analysis-first"]
    end

    subgraph L3["③ Agent / Copilot UI"]
        cards["Generative-UI answer cards<br/>· HITL accept/reject of a diff<br/>· tools: MCP · stream: SSE"]
    end

    generate --> cards
    generate --> gate

    obs["④ Observability<br/>OTel GenAI spans → Langfuse"]
    L1 -.->|traced| obs
    L3 -.->|traced| obs
```

<details>
<summary>Plain-text version (for terminal / CLI readers)</summary>

```text
┌─ Retrieval ────────────────────────────────────────────────────────────────┐
│ ingest statutes/regs → contextual chunking → embed + BM25 index            │
│   → hybrid retrieve (dense + sparse, RRF) → rerank → generate w/ citations │
│   → refuse-if-unsupported guard                                            │
│   ── all wrapped in an agentic retrieval loop (decide what/when to         │
│      retrieve, rewrite the query, self-check sufficiency) ──               │
└────────────────────────────────────────────────────────────────────────────┘
        │ traced (span-based, OpenTelemetry GenAI conventions)
        ▼
┌─ Agent / Copilot UI ────────────┐    ┌─ Evals ─────────────────────────────┐
│ generative-UI answer cards      │    │ golden Q&A set → faithfulness +     │
│ HITL accept/reject of a diff    │    │ citation-accuracy → CI quality gate │
│ tools: MCP · stream: SSE        │    │ (error-analysis-first methodology)  │
└─────────────────────────────────┘    └─────────────────────────────────────┘
```

</details>

## The eval harness (the point of the project)

> **Measured headline:** on this corpus, the full pipeline lifts **retrieval citation MRR +0.26 (0.57→0.83)** over a true-naive baseline — measured, not borrowed (full table below).

- Golden Q&A set built from authoritative regulator material — each item is `question → authoritative answer + the statute subsection it cites`.
- Scored for **faithfulness** and **citation accuracy**, and led by a _measured_ before/after number on this corpus (naive retrieval → the full pipeline), not a claimed one — see the table below.
- An **adversarial no-answer set** scores the system on _correctly refusing_ when no retrieved passage supports an answer — the refuse guard is a centerpiece, so it gets its own eval, separate from faithfulness.
- Wired into CI via **Promptfoo**: a GitHub Action runs the golden set on every PR (the real pipeline as a custom provider; faithfulness + citation-span checks as custom JS assertions), blocks merges below the quality threshold, and posts the before/after comparison. Traces land in **Langfuse** (OTel-native), which doubles as the score/dataset store for error-analysis.
- See [docs/evals.md](docs/evals.md).

The CI gate is a **regression floor**, not a quality target — three numbers, kept distinct: `gateFloor` (the CI cutoff, `EVAL_GATE_FLOOR`), `current` (the measured pass rate at the last capture), and `target` (the aspirational goal we ratchet toward). The floor only ever moves up as the pipeline improves; it is never set to the target and "hoped into." As of the 2026-06-14 capture (real Workers AI pipeline, after the `json_object` generation fix): `current` ≈ **57%** (25/44 gate pass rate), `gateFloor` = **50%** (`EVAL_GATE_FLOOR`, current − a margin for refresh variance), `target` = **70%**. The generation fix (`response_format` `json_schema`→`json_object`, which the small model had been collapsing to an empty claims array) cut answerable **over-refusal from 28/32 to 2/32** (answered 4→31, refusal precision 0.30→0.85) while holding refusal recall at **0.92** on the adversarial no-answer set. The measured naive→full delta on this corpus is led by **retrieval ranking** — citation **MRR +0.26 (0.57→0.83)** and recall **+0.09 (→0.89)** — flowing into citation-accuracy **+0.05** and semantic-faithfulness **+0.05**, with two small honest tradeoffs (refusal precision **−0.06** for recall **+0.08**, fact-faithfulness **−0.02**). With over-refusal resolved the remaining gap to `target` is the deferred **Cluster-C text↔quote entailment** work (a lone no-answer over-reach + occasional repetitive output).

| naive → full (retrieval-stack delta) | naive | full | Δ         |
| ------------------------------------ | ----- | ---- | --------- |
| retrieval citation **MRR**           | 0.57  | 0.83 | **+0.26** |
| retrieval citation recall            | 0.79  | 0.89 | +0.09     |
| citation accuracy (F1)               | 0.77  | 0.82 | +0.05     |
| refusal recall (no-answer set)       | 0.83  | 0.92 | +0.08     |

_Measured on this corpus (2026-06-14 capture, real Workers AI adapters); the full eight-metric table + the over-refusal before/after are in [docs/evals.md](docs/evals.md#the-headline-number). Semantic-faithfulness uses `FakeJudge` (Gemini grader deferred)._

## Corpus & licensing

**California's enacted claims-handling law** — Insurance Code **§790.03** (Unfair Insurance Practices Act; §790.03(h) enumerates the unfair claims-settlement practices) plus the Fair Claims Settlement Practices Regulations (**10 CCR §2695**) — **public domain as government edicts**. The golden set is mined from **California DOI market-conduct examination reports**, which cite the exact §790.03 / §2695 sections an insurer allegedly violated — regulator-authored ground-truth citations, not reverse-engineered. Sourced from official state text, **not** the NAIC's branded Model Laws compilation (which is copyrighted). New York is the designated, deferred second state. See [docs/corpus.md](docs/corpus.md) and [DECISIONS.md](DECISIONS.md) D12.

## Tech stack

| Concern       | Choice                                                                                                                                                                                                                       |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| App           | TanStack Start (React) + TypeScript                                                                                                                                                                                          |
| UI            | Tailwind v4 + shadcn/ui (Radix primitives, Base-UI escape hatch) — see DECISIONS D17                                                                                                                                         |
| LLM           | Co-located Cloudflare Workers AI — `bge-m3` (embed) · `bge-reranker-base` · `llama-3.1-8b-instruct-fast` (generate + loop). Gemini Pro reasoning is the planned agentic-loop swap (D11/D18, deferred)                        |
| Vector store  | Postgres + pgvector (Supabase), reached from Workers via Hyperdrive                                                                                                                                                          |
| Retrieval     | Hybrid dense + sparse (BM25 via Postgres FTS), RRF fusion, reranking, agentic loop                                                                                                                                           |
| Copilot UI    | Generative-UI answer cards + HITL diff, hand-built on shadcn/ui; agent↔user via a hand-built fetch-native **SSE** surface — no `@tanstack/ai` (D28). `@tanstack/ai` + `@tanstack/ai-react` are the deferred drop-in (D9/D17) |
| Observability | Hand-instrumented OpenTelemetry GenAI spans (`@microlabs/otel-cf-workers` + `@opentelemetry/api`) → Langfuse (OTLP). TanStack AI `otelMiddleware` is the additive drop-in when that surface lands (D27)                      |
| Evals         | Golden-set faithfulness + citation-span checks, CI-gated via Promptfoo                                                                                                                                                       |
| CI / deploy   | GitHub Actions · Cloudflare Workers (+ AI Gateway)                                                                                                                                                                           |

All framework-level choices are now resolved — see D9–D18 in [DECISIONS.md](DECISIONS.md). The only residuals are deliberate **tuning** values (embedding model + dimension, chunk size/overlap, reranker delta, judge prompt, CI threshold) that the error-analysis-first discipline sets from real traces rather than guessing up front.

## Prior art

This is deliberately **not** a claims-automation or damage-estimation product (Lemonade, Tractable, Sixfold operate there). It's a focused, eval-gated **reference-grounding** harness: the contribution is the retrieval/citation discipline and the measured eval methodology, applied to a domain where "cited answer → propose a compliant change → human approves" is the workflow.

## Scope & caveats

A **reference-grounding prototype, not filing-ready legal determinations.** It surfaces and cites controlling regulatory text and proposes human-reviewed changes; it does not render authoritative compliance rulings, and numeric reserve/calculation questions are intentionally out of the scored eval set (sentence-level faithfulness scoring is unreliable on raw numbers).

**MVP scope is deliberately narrow** — one state's claims-handling regulations, one structured artifact type, and the single review loop above. A **single tool-calling agent**, not a multi-agent system; MCP (tools) + a hand-built SSE agent↔user surface (no `@tanstack/ai` yet — D28) and OTel observability cover only what that one loop needs. The UI optimizes for provenance, diff visibility, and reviewability — not agent theatrics. Deferred tiers are listed in the roadmap and [DECISIONS.md](DECISIONS.md).

## Roadmap

This checklist is the **single source of truth for build progress** — slices are checked off as their PRs merge.

- **M1 — Retrieval backend:** ingest + contextual chunking + hybrid retrieval + rerank + citations + refuse guard, behind the agentic loop.
  - [x] Corpus acquisition + parse → structured citation tree (#1)
  - [x] Contextual chunking + chunk artifacts + validation (#6)
  - [x] Embed + BM25 index (Phase A: store + index)
  - [x] Reach store from Workers via Hyperdrive (Phase B)
  - [x] Hybrid retrieve (dense + sparse, RRF fusion) + rerank
  - [x] Generate with section-level citations + refuse-if-unsupported guard
  - [x] Agentic retrieval loop + query-complexity gate
- **M2 — Review workbench:** generative-UI answer cards + HITL diff/accept-reject surface, with an audit record of each decision (the change, the citations, accept/reject).
  - [x] Structured compliance-artifact schema (register row / SOP clause)
  - [x] Generative-UI answer cards (cited passage + source links + impact view)
  - [x] HITL diff propose + accept/reject surface
  - [x] Audit record (change + citations + decision)
  - [x] MCP tool exposure
- **M3 — Evals + hardening:** error-analysis on real traces → golden set → faithfulness/citation metrics → CI gate; tracing, rate limiting, error handling.
  - [x] Error-analysis on real traces (20–50, failure-mode clustering)
  - [x] Golden Q&A set + adversarial no-answer set
  - [x] Faithfulness + citation-span metrics
  - [x] Promptfoo CI gate (before/after delta on this corpus)
  - [x] OTel → Langfuse tracing, rate limiting, error handling
  - [x] Streaming surface — step-event SSE, hand-built (no `@tanstack/ai`; D28 refines the D17 plan)
  - [x] Over-refusal fix (D5 follow-up) — generation `json_schema`→`json_object`: answerable over-refusal 28→2, gate floor 25%→50%
- **M4 — Deploy + writeup:** live URL, `DECISIONS.md`, architecture diagram, eval results, demo walkthrough.
  - [x] Live Cloudflare Workers URL (+ AI Gateway) — <https://copilot.edshav.com>, the Workers AI binding routed through the authenticated `icc` AI Gateway (D29)
  - [x] Architecture diagram + measured eval results in README/`DECISIONS.md` — Mermaid four-layer + centerpiece-loop diagrams; measured naive→full delta (retrieval MRR +0.26) in [docs/evals.md](docs/evals.md#the-headline-number)
  - [x] Demo walkthrough — [docs/demo.md](docs/demo.md), live-deployment screenshots of the full loop
- **Later (deferred, by design):** online/production eval tier + feedback flywheel, guardrail spans, context/memory management, semantic caching.

## Local development

The app is built on a verified-green **TanStack Start (React)** scaffold on Cloudflare Workers (Tailwind v4 + shadcn/ui, [DECISIONS.md](DECISIONS.md) D16/D17). **M1–M3 are complete** — the retrieval backend, the review workbench (answer cards, HITL diff surface, audit record, MCP tool exposure), and the evals + hardening slice (golden set, faithfulness/citation metrics, Promptfoo gate, observability, over-refusal fix) have all landed; **M4 (deploy + writeup)** is wrapping up. See the [Roadmap](#roadmap) for live status.

```sh
pnpm install        # also installs the Lefthook git hooks (pre-commit + pre-push)

pnpm run db:setup   # start the local Postgres (icc-hitl-pg, pgvector :5544) + migrate + fake-index + seed

pnpm dev            # local dev server on :3000 (Vite + Cloudflare plugin → workerd, SSR)
pnpm run build      # client + SSR worker bundle → dist/
pnpm run deploy     # build + wrangler deploy to Cloudflare Workers

pnpm check          # canonical gate: typecheck + lint + format:check + test
pnpm test           # Vitest — ingest + shared unit/validation tests
pnpm run format     # oxlint --fix, then oxfmt
```

`pnpm check` is the single validation command — the Lefthook pre-push hook and CI both run it verbatim (see below), so a clean local push is a clean CI run.

Because the Worker has a `HYPERDRIVE` binding (M1 Phase B), `pnpm dev` emulates Hyperdrive against a local Postgres. `pnpm run db:setup` brings that up end-to-end: `db:up` start-or-creates the `icc-hitl-pg` pgvector container (`127.0.0.1:5544`, plain `docker` — no Compose plugin needed) and waits for it, then `db:bootstrap` migrates, fake-indexes the 227 CA chunks, and seeds the bundled register — all idempotent, so re-running never clobbers an accepted edit. [wrangler.jsonc](wrangler.jsonc)'s `localConnectionString` **and** the offline CLIs both default to that same `127.0.0.1:5544`, so the everyday path needs no `DATABASE_URL` or `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` override (Hyperdrive connects lazily — only when a route uses the binding — so `pnpm dev` boots even before the container is up). Point dev or the CLIs at a different DB (e.g. Supabase) with `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE` / `DATABASE_URL`. See [docs/local-dev.md](docs/local-dev.md) for the full four-context data topology.

`pnpm run retrieve:query "<question>"` runs the cheap-path hybrid retrieve (embed query → dense+sparse → RRF fuse → rerank) over the already-indexed store and prints ranked hits with their source citation. `EMBEDDER=fake RERANKER=fake` runs fully offline (deterministic, no creds), or set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI embedder + `@cf/baai/bge-reranker-base` reranker.

`pnpm run answer:query "<question>"` runs the full gate-aware pipeline: the query-complexity gate routes single-clause lookups to the cheap path (one hybrid retrieve → generate) and multi-section / cross-reference / comparison queries to the agentic loop (decompose → retrieve → self-check sufficiency → re-retrieve), then generates a grounded answer with section-level citations under the refuse-if-unsupported guard. It prints a route line (`path=cheap|complex`, matched signals, iteration count) then the cited answer or `REFUSED [reason]`. `EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake` runs fully offline (deterministic, no creds); set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI embedder + reranker + generator + loop reasoner.

`pnpm run eval:mine` fetches the CA DOI market-conduct exam documents listed in `evals/golden/sources.json` (`curl` + Ghostscript text extraction, deterministic — no LLM paraphrase) and prints their claims-handling findings for authoring the golden set. `pnpm run validate:golden` runs the self-consistency + coverage gate over the committed `evals/golden/{golden,no-answer}.json` (vitest, no DB). See [evals/golden/README.md](evals/golden/README.md).

`pnpm run eval:score` runs the golden + no-answer questions through the full pipeline (real adapters, or `FAKE_AI=1` + `*=fake` offline), captures each output to `evals/golden/outputs.ndjson`, and writes a layer-grouped `evals/golden/scorecard.json` (retrieval citation recall/MRR · generation citation-validity/accuracy/fact/semantic · refusal precision/recall). The deterministic scorers are CI-tested on fixtures; the live capture is creds-gated like `eval:capture`. The semantic-faithfulness number uses `FakeJudge` (Gemini grader deferred — see DECISIONS.md D5).

The workbench page at `/` is the M2 answer-card surface: ask a question, get a rendered card — the grounded answer, each verified claim expandable to its cited passage with the quote marked and a link to the official source text, an **impact view** of which register clauses the cited law touches, and the route badge (`path: cheap|complex`). It calls `POST /api/answer`, which runs the same gate-aware pipeline in the Worker over `env.AI` **binding** adapters and assembles the card payload server-side (the register itself is read from Postgres — seed it once with `pnpm run seed:register`). Set `FAKE_AI=1` in `.dev.vars` to run it offline on the deterministic fake adapters (pair with an `EMBEDDER=fake`-indexed store); refusals render as a first-class card, not an error. The answer surface now **streams** — `POST /api/answer/stream` tees each pipeline step (route → plan → retrieve → assess → generate → verify) to a live **assembly timeline** over SSE, then delivers the verified card whole; the timeline collapses into a "How this answer was assembled" provenance disclosure (D28). The non-streaming `POST /api/answer` stays for MCP + programmatic use.

Conflict rows in the impact view carry the **HITL diff surface** (the centerpiece loop's steps 3–6): **Propose fix** calls `POST /api/propose`, which fetches the row's controlling-law text by citation from the indexed corpus (server-grounded — never client-supplied evidence) and has the model draft a _minimal_ revision; the diff card shows the word-level change, the `conflict → conforms` status transition it carries, the rationale, and the law it is grounded in (expandable passages + official source links). **Accept** (`POST /api/decide`) writes the revision to the register through a before-state-checked update — a stale proposal or double-accept is refused with a 409, and **reject writes nothing**. The next question's impact view reflects the accepted change. Each decision (accept or reject) is appended to a per-row **Decision history**: `POST /api/decide` records it atomically with the write (reject records too, writing nothing) and returns the entry, and `GET /api/audit?artifactId&rowId` serves the trail, newest first.

The same read + propose capabilities are exposed as **MCP tools** at a single stateless Streamable-HTTP endpoint, `POST /api/mcp` — four tools (`ask_compliance_question`, `get_compliance_register`, `propose_clause_fix`, `get_audit_trail`) over the shared `src/server` services. There is **no write tool**: the accept/reject stays a human action in the workbench, so the protocol can read and propose but never mutate the register. With the dev server running, point an MCP client at it — e.g. `npx @modelcontextprotocol/inspector`, then Transport = **Streamable HTTP**, URL = `http://localhost:3000/api/mcp`, Connect — and drive the same loop: `get_compliance_register` → pick a `conflict` row → `ask_compliance_question` → `propose_clause_fix` (each tool returns a readable text summary plus the structured payload; a `conforms` row returns an error result, and proposing writes nothing).

The M1 ingest slice has its own corpus → chunks pipeline:

```sh
pnpm run parse:corpus     # raw statute/reg text → structured citation tree
pnpm run validate:corpus  # validate the structured corpus artifact
pnpm run chunk:corpus     # structured tree → contextual chunks
pnpm run validate:chunks  # validate the chunk artifact
```

### Continuous integration

[.github/workflows/ci.yml](.github/workflows/ci.yml) is the **pre-merge gate** — it runs on every pull request (not on pushes to `main`) in two jobs:

- **`checks`** — runs `pnpm check` (the _same_ command the Lefthook pre-push hook runs locally) plus a production `build` to confirm the Worker bundle compiles. The validation pipeline lives in [package.json](package.json), never duplicated in YAML — change it there, not here.
- **`evals`** — replays the committed golden-set capture through Promptfoo (`promptfooconfig.yaml`), scoring each item with the `src/evals/score.ts` scorers as custom assertions, and **fails the PR below the regression floor** (`EVAL_GATE_FLOOR`). Deterministic and secret-free (replay provider + `FakeJudge`), so it runs on fork PRs too. A diagnostic step posts the layered `retrieval`/`generation`/`refusal` scorecard to the job summary. The headline **naive→full delta** and the capture itself are refreshed by the manual **`eval-refresh`** workflow (real pipeline, Cloudflare secrets).

These two jobs are the **required status checks** in branch protection, so a red PR can't merge. The Promptfoo eval gate (golden-set faithfulness + citation-span checks) is the `evals` job — see the [Roadmap](#roadmap).

[.github/workflows/deploy.yml](.github/workflows/deploy.yml) is the **deploy** half: on the merge to `main` it runs `pnpm run deploy` (`vite build && wrangler deploy`) to ship the Worker to Cloudflare. It carries only the `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secrets and is serialized by a `deploy-main` concurrency group (never cancels an in-flight rollout). The PR gate already validated the commit, so deploy doesn't re-run checks/evals — its own `vite build` is the one safety net on the merge path.

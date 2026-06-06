# Insurance Compliance Copilot

A citation-grounded regulatory-compliance copilot over public-domain US insurance law. Ask a claims-handling or policy question, get an answer grounded in **cited statute/regulation passages** — and, for change-proposing actions, a **human-approved diff** to a structured compliance artifact.

> **Status:** work in progress — architecture **and the full framework stack are now locked** ([DECISIONS.md](DECISIONS.md), D1–D17; the framework pivoted to **React** in D16/D17, superseding the earlier Solid choice). The scaffold on disk is still the superseded Solid build; a **React re-scaffold** is the next build task. Private during the build; goes public when the eval gate is green and the demo is deployed.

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

## What it is

Compliance reviewers at an insurer have to answer "does this procedure conform to the regulation, and if not, what's the minimal change?" against a body of statutes and regulations that is large, cross-referential, and unforgiving about citations. This copilot does two things, as **one linked system with two surfaces**:

1. **A RAG + evals backend** over state-enacted insurance statutes and claims-handling regulations — every answer is grounded in retrieved passages with section-level citations, and the system **refuses when retrieval doesn't support an answer**.
2. **An agent-native review workbench** on top — generative-UI answer cards (cited passage + source links + an impact view), and for change-proposing actions, the agent proposes a **diff to a structured artifact** (a clause→controlling-statute compliance register, a policy schedule, or an SOP) that a human must **accept or reject** before anything is written.

The credibility anchor is the **eval harness**, not the chat UI: a golden Q&A set built from real regulator material, scored for faithfulness and citation accuracy, with a measured before/after delta and a CI gate.

## Architecture at a glance

Four layers — see [docs/architecture.md](docs/architecture.md) for detail.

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
│ tools: MCP · UI: TanStack AI    │    │ (error-analysis-first methodology)  │
└─────────────────────────────────┘    └─────────────────────────────────────┘
```

## The eval harness (the point of the project)

- Golden Q&A set built from authoritative regulator material — each item is `question → authoritative answer + the statute subsection it cites`.
- Scored for **faithfulness** and **citation accuracy**; the README will lead with a _measured_ before/after number on this corpus (naive retrieval → the full pipeline), not a claimed one.
- An **adversarial no-answer set** scores the system on _correctly refusing_ when no retrieved passage supports an answer — the refuse guard is a centerpiece, so it gets its own eval, separate from faithfulness.
- Wired into CI via **Promptfoo**: a GitHub Action runs the golden set on every PR (the real pipeline as a custom provider; faithfulness + citation-span checks as custom JS assertions), blocks merges below the quality threshold, and posts the before/after comparison. Traces land in **Langfuse** (OTel-native), which doubles as the score/dataset store for error-analysis.
- See [docs/evals.md](docs/evals.md).

## Corpus & licensing

**California's enacted claims-handling law** — Insurance Code **§790.03** (Unfair Insurance Practices Act; §790.03(h) enumerates the unfair claims-settlement practices) plus the Fair Claims Settlement Practices Regulations (**10 CCR §2695**) — **public domain as government edicts**. The golden set is mined from **California DOI market-conduct examination reports**, which cite the exact §790.03 / §2695 sections an insurer allegedly violated — regulator-authored ground-truth citations, not reverse-engineered. Sourced from official state text, **not** the NAIC's branded Model Laws compilation (which is copyrighted). New York is the designated, deferred second state. See [docs/corpus.md](docs/corpus.md) and [DECISIONS.md](DECISIONS.md) D12.

## Tech stack

| Concern       | Choice                                                                                  |
| ------------- | --------------------------------------------------------------------------------------- |
| App           | TanStack Start (React) + TypeScript                                                     |
| UI            | Tailwind v4 + shadcn/ui (Radix primitives, Base-UI escape hatch) — see DECISIONS D17    |
| LLM           | Gemini Pro (full loop) + co-located Cloudflare Workers AI (cheap path), via TanStack AI |
| Vector store  | Postgres + pgvector (Supabase), reached from Workers via Hyperdrive                     |
| Retrieval     | Hybrid dense + sparse (BM25 via Postgres FTS), RRF fusion, reranking, agentic loop      |
| Copilot UI    | Generative UI + HITL via TanStack AI + `@tanstack/ai-react` (see DECISIONS D16/D17)     |
| Observability | OpenTelemetry GenAI spans (TanStack AI `otelMiddleware`) → Langfuse                     |
| Evals         | Golden-set faithfulness + citation-span checks, CI-gated via Promptfoo                  |
| CI / deploy   | GitHub Actions · Cloudflare Workers (+ AI Gateway)                                      |

All framework-level choices are now resolved — see D9–D17 in [DECISIONS.md](DECISIONS.md) (the framework pivoted Solid→React in D16/D17). The only residuals are deliberate **tuning** values (embedding model + dimension, chunk size/overlap, reranker delta, judge prompt, CI threshold) that the error-analysis-first discipline sets from real traces rather than guessing up front.

## Prior art

This is deliberately **not** a claims-automation or damage-estimation product (Lemonade, Tractable, Sixfold operate there). It's a focused, eval-gated **reference-grounding** harness: the contribution is the retrieval/citation discipline and the measured eval methodology, applied to a domain where "cited answer → propose a compliant change → human approves" is the workflow.

## Scope & caveats

A **reference-grounding prototype, not filing-ready legal determinations.** It surfaces and cites controlling regulatory text and proposes human-reviewed changes; it does not render authoritative compliance rulings, and numeric reserve/calculation questions are intentionally out of the scored eval set (sentence-level faithfulness scoring is unreliable on raw numbers).

**MVP scope is deliberately narrow** — one state's claims-handling regulations, one structured artifact type, and the single review loop above. A **single tool-calling agent**, not a multi-agent system; MCP (tools) + the TanStack AI agent-UI layer and observability surface only what that one loop needs. The UI optimizes for provenance, diff visibility, and reviewability — not agent theatrics. Deferred tiers are listed in the roadmap and [DECISIONS.md](DECISIONS.md).

## Roadmap

- **M1 — Retrieval backend:** ingest + contextual chunking + hybrid retrieval + rerank + citations + refuse guard, behind the agentic loop.
- **M2 — Review workbench:** generative-UI answer cards + HITL diff/accept-reject surface, with an audit record of each decision (the change, the citations, accept/reject).
- **M3 — Evals + hardening:** error-analysis on real traces → golden set → faithfulness/citation metrics → CI gate; tracing, rate limiting, error handling.
- **M4 — Deploy + writeup:** live URL, `DECISIONS.md`, architecture diagram, eval results, demo walkthrough.
- **Later (deferred, by design):** online/production eval tier + feedback flywheel, guardrail spans, context/memory management, semantic caching.

## Local development

The app is **scaffolded** — a bare TanStack Start app on Cloudflare Workers. ⚠️ The scaffold **on disk** is still the now-superseded **Solid** build (Tailwind v4 + Kobalte, [DECISIONS.md](DECISIONS.md) D15); the framework decision has since pivoted to **React** (Tailwind v4 + shadcn/ui, D16/D17), so a **React re-scaffold** precedes feature work (M1–M3).

```sh
pnpm install
pnpm dev            # local dev server on :3000 (Vite + Cloudflare plugin → workerd, SSR)
pnpm run build      # client + SSR worker bundle → dist/
pnpm run typecheck  # tsc --noEmit
pnpm run lint       # ESLint (flat config)
pnpm test           # Vitest (none yet)
pnpm run deploy     # build + wrangler deploy to Cloudflare Workers
```

# Insurance Compliance Copilot

A citation-grounded regulatory-compliance copilot over public-domain US insurance law. Ask a claims-handling or policy question, get an answer grounded in **cited statute/regulation passages** — and, for change-proposing actions, a **human-approved diff** to a structured compliance artifact.

> **Status:** work in progress. Private during the build; goes public when the eval gate is green and the demo is deployed.

## The core workflow

A compliance reviewer asks a question against the controlling regulations and gets a cited answer plus a reviewable, human-approved change:

> _"Does our denial-letter SOP meet the claims-handling response-timeline requirements in a state's Unfair Claims Settlement Practices Act?"_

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
- Wired into CI: a GitHub Action blocks merges below a quality threshold.
- See [docs/evals.md](docs/evals.md).

## Corpus & licensing

State-enacted insurance statutes and regulations (e.g. a state's Unfair Claims Settlement Practices Act and its claims-handling regs) — **public domain as government edicts**. Sourced from official state-legislature text / established public-law mirrors, **not** the NAIC's branded Model Laws compilation (which is copyrighted). See [docs/corpus.md](docs/corpus.md).

## Tech stack

| Concern       | Choice                                                                     |
| ------------- | -------------------------------------------------------------------------- |
| App           | TanStack Start (SolidJS, latest) + TypeScript                              |
| LLM           | LLM provider via TanStack AI (provider-agnostic open source AI SDK)        |
| Vector store  | Postgres + pgvector (Supabase)                                             |
| Retrieval     | Hybrid dense + sparse (BM25), RRF fusion, reranking, agentic loop          |
| Copilot UI    | Generative UI + HITL via TanStack AI + `@tanstack/ai-solid` (see DECISIONS D9) |
| Observability | Span-based tracing over OpenTelemetry GenAI semantic conventions           |
| Evals         | Golden-set + faithfulness/citation, CI-gated — **tooling TBD**             |
| CI / deploy   | GitHub Actions · cloud platform for deploying and hosting web applications |

Framework-level choices marked **TBD** are resolved in the first build task and recorded in [DECISIONS.md](DECISIONS.md).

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

To be filled in once the framework decisions are made and the app is scaffolded.

# Spec

A one-page product spec for the demo. Kept tight on purpose; expand inline as the build clarifies things.

## Problem

A compliance reviewer at an insurer must answer, against a large and cross-referential body of statutes/regulations: _"Does this claims-handling procedure (or policy clause / SOP) conform to the controlling regulation — and if not, what is the minimal change that brings it into conformance?"_ Getting the **citation** right matters as much as getting the answer right.

## User

A claims-compliance reviewer / regulatory analyst working inside the insurer. Not a consumer-facing tool.

## The killer action

Inside a review workbench:

1. The reviewer asks a regulatory question.
2. The agent answers, **grounded in cited statute/regulation passages**, and renders a generative-UI **answer card** — the passage, source links, and an impact view of which rules a procedure touches.
3. For a change-proposing action, the agent proposes a **diff to a structured artifact** — a clause→controlling-statute compliance register, a policy schedule, or an SOP — to bring it into conformance with a specific cited regulation.
4. The diff requires explicit **accept / reject** before anything is written. Human-in-the-loop is the default, not an option.

The diff lands on a **structured artifact** (a register row, a schedule field) rather than loose prose, so the change stays crisp and reviewable.

## Surfaces

- **Backend:** RAG over the regulatory corpus + the eval harness. This is the credibility anchor.
- **Frontend:** an agent-native review workbench (generative-UI cards + the HITL diff surface).

## Golden Q&A (drives the eval)

Each eval item is `question → authoritative answer + the statute subsection it cites`, mined from authoritative regulator material (statutes/regs plus the public trail around them: department-of-insurance bulletins, market-conduct exam findings, consumer-complaint dispositions). See [evals.md](evals.md) and [corpus.md](corpus.md).

## Success metric

A _measured_ before/after on this corpus: faithfulness + citation accuracy, naive retrieval → the full pipeline. Reported as the project's own numbers on its own corpus, never borrowed from a vendor benchmark.

## Out of scope

- Claims automation / damage estimation / underwriting decisions.
- Filing-ready or authoritative legal determinations (this is a reference-grounding prototype).
- Numeric reserve/calculation questions in the scored eval set (sentence-level faithfulness is unreliable on raw numbers).

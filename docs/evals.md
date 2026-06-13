# Evals

The eval harness is the point of the project. "I built evals" is a weak signal; a **measured delta on a real corpus**, gated in CI, is the strong one. This document is the methodology.

## Method: error-analysis first

Before building any eval infrastructure, **review 20–50 real traces and cluster the failure modes by hand.** Build metrics from what's actually failing, not from a generic metric checklist. This is the discipline the leading evals practitioners follow, and it's what makes the eval set measure something real.

Sequence: run the naive pipeline → look at 20–50 outputs → cluster failures (wrong passage retrieved? right passage, wrong citation? hallucinated subsection? should-have-refused?) → _then_ encode those into metrics and a golden set.

## The golden Q&A set

Each item: `question → authoritative answer + the statute subsection it cites`, mined from authoritative regulator material (see [corpus.md](corpus.md)). The cited subsection is part of the ground truth — citation accuracy is scored, not just answer text.

## Metrics

- **Faithfulness** — is the answer supported by the retrieved passages (no ungrounded claims)?
- **Citation accuracy** — does the answer cite the _correct_ controlling statute/subsection? Verified by **citation-span checking**: the cited span must actually exist in the source text and support the claim, not merely be well-formed.
- Retrieval-level diagnostics (hit rate / rank of the correct passage). **Keep retrieval evals and generation evals separable**, so a regression points at the layer that broke.

**Excluded:** numeric reserve/calculation questions — sentence-level faithfulness scoring is unreliable on raw numbers. Keep them out of the scored set.

These metrics are implemented as pure scorers in `src/evals/score.ts` (faithfulness via `expectedFacts` + the `Judge` seam; citation accuracy via citation-span checking against enacted corpus text in `loadCorpusText`), aggregated by `scoreGoldenSet` into a layer-grouped `Scorecard` (retrieval / generation / refusal). The Promptfoo CI gate wraps them — see the CI gate section below.

## Adversarial / no-answer set

The refuse-if-unsupported guard is a centerpiece, so it gets its own scored set: questions with **no supporting passage in the corpus**, where the correct behavior is to refuse. Scored on refusal precision/recall, separate from faithfulness — a system that answers everything fails here even if its faithfulness on answerable questions looks high.

## Regression cases

Every failure surfaced by error-analysis becomes a **stored regression case** in the golden set, so a fixed failure can't silently return.

## The headline number

A _measured_ before/after on this corpus — naive retrieval → the full pipeline (contextual + hybrid + rerank + refuse guard). Report the project's own numbers on its own corpus.

> ⚠️ The often-cited contextual-retrieval lift figures come from a vendor benchmark on **non-legal** corpora — they are directional only. The before/after here **must be measured on the insurance corpus**, never assumed or borrowed.

## CI gate

A GitHub Action (`evals` job) runs the golden set on every PR and **blocks merges below the regression floor.** The pipeline wires into Promptfoo as a **replay provider** over a committed capture, and the faithfulness + citation-span scorers (`src/evals/score.ts`) are **custom JS assertions** — the same pure functions `scoreGoldenSet` aggregates, so the gate and the scorecard never disagree. The gate is deterministic and secret-free (frozen capture + `FakeJudge`); a separate `eval-refresh` workflow re-runs the real pipeline (Cloudflare secrets) to refresh the capture and recompute the **measured naive→full delta** — the headline number. A staleness guard in `pnpm check` fails if the capture drifts from the golden data or the `src/retrieval` source that produced it. Per-metric _visibility_ is on now (assertion `metric:` tags + the layered diagnostic scorecard); per-metric _hard floors_ are deferred future work.

## Deferred — online / production tier (additive)

The offline golden-set + CI gate is the core. The **online/production eval tier + feedback flywheel** — production traces → datasets → error analysis → eval improvements — is deferred. It consumes the traces the system already emits (see observability in [architecture.md](architecture.md)), so it layers on without a rewrite. There is no hard "score within minutes" requirement; an asynchronous online tier is sufficient.

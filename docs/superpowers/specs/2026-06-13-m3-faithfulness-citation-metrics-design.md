# Design — M3 slice 3: Faithfulness + citation-span metrics (scorers)

> Status: proposed. Third M3 slice, after error-analysis (slice 1) and the golden
> set (slice 2). Implements the **scorers** the error-analysis report's §6 handoff
> named; the **Promptfoo CI gate + real LLM judge** is the explicit _next_ slice
> (D14 / CLAUDE.md). External design review integrated (citation-centric retrieval
> metric, precision/recall surfacing, graded fact-faithfulness, narrowed judge seam,
> layer-grouped scorecard).

## Goal

Turn the golden Q&A set + adversarial no-answer set into **measured scores**: a
suite of pure, deterministic scorers (plus one LLM-judge _seam_) that grade a
captured pipeline output against the golden ground truth, aggregated into a
single **layer-grouped scorecard** (`retrieval` / `generation` / `refusal`). The
scorers are the unit Promptfoo wraps as custom JS assertions next slice; the
scorecard is the inspectable artifact now.

The design is anchored to what error-analysis actually found (see
[evals/error-analysis/report.md](../../../evals/error-analysis/report.md) §6):
the dominant failure was **over-refusal** with retrieval often _fine_, plus one
**answered-but-wrong** trace (the 40-vs-15-day acknowledgement conflation). The
metric set is built to localize exactly those: separate retrieval signal from
generation signal from refusal signal, and make the 40-vs-15 trap a deterministic
assertion.

## Scope boundary

**In scope (this slice):**

- Pure scorers in `#/evals` (barrel-exported, `node:fs`-free, workerd-safe).
- A narrow `Judge` seam (interface + deterministic `FakeJudge`).
- An aggregate `scoreGoldenSet()` → layer-grouped `Scorecard`.
- A node-only `eval:score` CLI: run the golden + no-answer questions through the
  real pipeline (creds-gated, like `eval:capture`) → capture outputs → score →
  write `scorecard.json` + print a grouped summary. `FAKE_AI`/`*=fake` runs it
  offline for wiring (numbers illustrative only).
- A targeted **`#/shared` text-match extraction** so the pipeline guard and the
  span scorer share one normalization fold (see "Shared extraction").
- Fixture-driven unit tests (the CI-safe gate; no DB, no creds).

**Out of scope (deferred, by design):**

- **Promptfoo wiring + the CI quality gate** → next slice (D14).
- **The real Gemini judge** → next slice. The seam ships with `FakeJudge`; the
  real grader swaps in behind the interface (D14 leaves the judge model/prompt
  open).
- **The naive-vs-full before/after delta** → next slice. This slice scores the
  full pipeline only; the _baseline_ and the _delta chart_ land with Promptfoo.
- Online/production eval tier (D5 deferred).

## The resolved forks (from brainstorming + review)

1. **Faithfulness = deterministic core + judge seam** (not deterministic-only, not
   a real judge now). Deterministic fact-faithfulness via `expectedFacts` is the
   centerpiece; open-ended claim↔evidence entailment is the seam.
2. **Slice scope = scorers + offline scorecard CLI** (not scorers-only, not a full
   before/after harness). Mirrors the error-analysis **capture → score** split.
3. **Citation-span validated against ENACTED CORPUS TEXT**, not retrieved passages
   — `docs/evals.md`'s mandate ("must exist in the _source text_") and keeps
   retrieval artifacts out of generation scoring.
4. **`#/shared` text-match extraction approved**, minimum surface only.

## Layout — code/data split

Pure scorers live in the `#/evals` barrel; `node:fs`/pipeline entries stay out
(D11), exactly as `load.ts` / `capture-traces.ts` already do.

```
src/evals/
  score.ts          # PURE: scorers + scoreGoldenSet() + Scorecard/ItemScore types   → barrel
  judge.ts          # Judge interface + FakeJudge (deterministic)                     → barrel
  score.test.ts     # fixture-driven unit tests (CI-safe; no DB/creds/jsdom)
  corpus-text.ts    # node-only: loadCorpusText() → Map<citation, enactedText>        → NOT in barrel
  eval-score.ts     # node-only CLI (`eval:score`): pipeline → capture → score        → NOT in barrel
src/shared/
  text-match.ts     # EXTRACTED: normalize / normalizeWithMap / locateSpan            → #/shared barrel
evals/golden/
  outputs.ndjson    # captured real-adapter pipeline outputs (committed, like traces.ndjson)
  scorecard.json    # aggregate Scorecard snapshot (committed; human-inspectable)
```

Import direction (D8): `#/evals` `score.ts` imports the span primitive from
`#/shared` (value import — allowed, shared is the leaf) and `GroundedAnswer` /
`CitedPassage` from `#/retrieval` **type-only** (as `capture.ts` already does).
The node-only `corpus-text.ts` reads `corpus/ca/structured` through
`corpusDocumentSchema` (same as `loadCorpusCitations`) and feeds the pure scorer.

## The metric set

Each scorer returns `MetricScore = { pass: boolean; score: number /*0..1*/; reason: string }`
(+ a metric-specific `detail`), a 1:1 shape for a Promptfoo `type: 'javascript'`
assertion. Mapped to the three mandates (report §6, `docs/evals.md`, D14):

**Threshold policy (review).** The scorer's source of truth is the **continuous
`score`**; `pass` is `score >= DEFAULT_THRESHOLDS[metric]`, where
`DEFAULT_THRESHOLDS` is a single centralized constant marked **Promptfoo/D5-overridable**
(the CI threshold is deferred tuning per D5 — the scorer must not hardcode it). No
metric bakes a literal pass cutoff inline. Scorers accept an optional threshold
override so Promptfoo can set the gate value next slice without re-implementing the
metric; genuine hard violations still surface through `score` itself (a contradicted
fact is `score = 0`; an unlocatable quote drops `score < 1`), so even a strict
threshold catches them.

### A — Citation-span validity (deterministic; `generation`)

For each claim of an answered output, its `quote` must be verbatim-present in the
**enacted text of its cited section** (the node's own text concatenated with its
descendants, so a section-level citation covers a subsection quote). Uses the
extracted `locateSpan` over the shared normalization fold — the _same_ fold the
pipeline guard uses, so the two can never disagree on "quote exists."

- `pass` = every claim quote located; `score` = located / total claims.
- `detail`: per-claim located/citation, and any claim whose cited citation is
  absent from the corpus (also a B failure).

### B — Citation accuracy (deterministic; `generation`)

Do the answer's claim citations **cover** the golden `requiredCitations`?
Subsection-aware via the canonical citation model (`parseCitation`/`formatCitation`).

**Coverage semantics — directional (review).** A required `R` is _covered_ by an
answer citation `A` only when `A` is **as-specific-or-more** than `R`: `A === R`,
or `A` is a subsection-**descendant** of `R` (e.g. `R = 2695.7(b)` covered by
`A = 2695.7(b)(1)`). Citing the **parent / a broader** section does **not** cover a
specific required subsection (`R = 2695.7(b)(1)` is _not_ covered by `A = 2695.7`) —
the metric rewards naming the controlling subsection precisely. `A` is _relevant_
when it covers some `R`. The golden set's `requiredCitations` are authored at
subsection precision, so the lenient (descendant) direction rarely fires today; the
rule is documented here and echoed in `evals/golden/README.md` so annotators adding
items know exactly what coverage means before scores depend on it (the review's
flagged "most likely to surprise later" area).

- `recall` = covered required / |required|; `precision` = relevant answer
  citations / |distinct answer citations|; `score` = F1(precision, recall).
- `pass` = `score >= DEFAULT_THRESHOLDS.citationAccuracy` (threshold-policy above),
  **not** a hardcoded `recall === 1` — a single missing citation degrades the score
  rather than flipping a brittle bit, and Promptfoo owns the final cutoff. Both
  precision and recall are surfaced in `detail`: an over-citing answer (recall 1,
  precision <1) and an under-citing answer (recall <1) are different failures and
  must not collapse to one number.

### C — Fact-faithfulness (deterministic; `generation`) — **centerpiece**

The machine-checkable Cluster-C trap. C is a **high-precision contradiction
detector, not a complete factuality evaluator** (review): when it fires, the answer
really did state a conflicting value; it makes **no high-recall claim** — facts it
can't structurally check are the judge's (D) job, never a silent C pass. Read its
score as "no caught contradiction," not "fully faithful." For each
`expectedFact { key, value, unit }`:

- **present**: the answer states `value` co-located with `unit` (numeric facts:
  regex `\b<value>\b` within a unit window, unit normalized — "calendar days" ~
  "days"; string facts: normalized substring).
- **contradicted** (bounded heuristic): a _different_ value appears bound to the
  _same_ unit in the answer. This is a **scoped scan, not general NLI** — it
  catches "acknowledge within **40** days" when the fact is **15** calendar days
  (the real error-analysis instance), and explicitly defers open-ended
  entailment to metric D.

Graded scoring (review's table), contradictions punished hardest:

| Situation                             | score         | pass  |
| ------------------------------------- | ------------- | ----- |
| all facts present, none contradicted  | 1.0           | true  |
| some facts missing (no contradiction) | present/total | false |
| any fact contradicted                 | 0.0           | false |

`detail` lists present / missing / contradicted facts by `key`.

### D — Semantic faithfulness (judge seam; `generation`)

Open-ended claim↔evidence entailment — the general case C's heuristic can't cover.
**Narrow seam** (review): the interface is _only_ entailment, no scores/CoT, so the
fake is trivial and the Gemini swap is trivial.

```ts
export interface Judge {
  readonly id: string
  entails(input: { claim: string; evidence: string }): Promise<boolean>
}
```

- `evidence` = the claim's verified `quote` (the span the claim is grounded in).
- Scorer: `pass` = every claim entailed; `score` = entailed / total; the scorer
  synthesizes the human-readable `reason`.
- `FakeJudge`: deterministic — default rule is salient-token overlap between
  `claim` and `evidence`, with an optional injected verdict map for tests. Its
  number is **illustrative until the real judge lands** (stated in the scorecard).

### E — Refusal correctness (deterministic; `refusal`) — **first-class**

Per item, expected behavior vs. actual, with `refuse` as the positive class
(so over-refusal — the dominant cluster — shows up as low _precision_):

|                       | refused (actual)     | answered (actual)        |
| --------------------- | -------------------- | ------------------------ |
| no-answer (expected)  | TP (correct refusal) | FN (should-have-refused) |
| answerable (expected) | FP (over-refused)    | TN (correct answer)      |

- `refusalPrecision` = TP / (TP + FP) — over-refusing answerable items lowers it.
- `refusalRecall` = TP / (TP + FN) — answering an adversarial item lowers it.
- Both surfaced at the **top of the scorecard** (review: likely a headline chart),
  with per-item `over-refused` / `should-have-refused` flags.

### F — Retrieval diagnostic (deterministic; `retrieval`) — **kept, citation-named**

Separable retrieval signal so a scorecard drop decomposes into "retrieval or
generation?" (review's architectural argument; D3 makes retrieval first-class).
Over the captured `passages` of an answerable item, for its `requiredCitations`:

- `citationRecall` = required citations present anywhere in the retrieved set
  (a passage covers `R` if its citation is `R` or a descendant) / |required|.
- `citationMrr` = mean over required of `1/rank` of the first covering passage
  (0 if absent).
- `detail`: per-required `citationRank` (optional, for triage).

This is what distinguished Cluster A (over-refusal _despite_ rank-1 retrieval)
from Cluster B (wrong-passage) in the report — it earns its place. **Likely to
graduate to headline (review):** a retrieval-recall move (`0.96 → 0.72`) localizes a
regression instantly, where a generation-faithfulness move (`0.78 → 0.74`) usually
needs investigation — so `citationRecall` alongside `refusalPrecision`/`refusalRecall`
are the metrics most likely to lead the eventual scorecard, even though this slice
files F as a diagnostic.

## The scorecard (layer-grouped)

`scoreGoldenSet(outputs, golden, noAnswer, { corpusText, judge })` → `Promise<Scorecard>`,
grouped to mirror the pipeline `retrieve → generate → refuse guard` (review):

```ts
export type Scorecard = {
  retrieval: { citationRecall: number; citationMrr: number }
  generation: {
    citationValidity: number // mean A over answered answerable items
    citationAccuracy: number // mean B (F1)
    factFaithfulness: number // mean C
    semanticFaithfulness: number // mean D  (illustrative until real judge)
  }
  refusal: { precision: number; recall: number }
  counts: {
    answerable: number
    noAnswer: number
    answered: number
    refused: number
    overRefused: number
    shouldHaveRefused: number
  }
  judge: string // judge.id — records FakeJudge vs the real grader
  items: ItemScore[] // per-item breakdown for triage
}
```

`ItemScore` carries the item id, expected vs. actual behavior, and the per-metric
`MetricScore`s for answered answerable items (A–D, F) — so a regression points at a
metric _and_ an item. Generation means are taken over **answered answerable items
only** (a refused answerable item is an E failure, not an A–D zero, keeping the
layers from contaminating each other).

## Shared extraction (`src/shared/text-match.ts`)

Minimum surface, mechanical lift from `src/retrieval/generate/verify.ts`:

```ts
export function normalizeWithMap(s: string): { norm: string; map: number[] }
export function normalize(s: string): string
export function locateSpan(
  haystack: { norm: string; map: number[] },
  needleNorm: string,
): { start: number; end: number } | null // source offsets, or null
```

`verify.ts` keeps `verifyClaims` and **all** provenance resolution (corroboration,
ambiguity drop, rerank tie-break) — only the fold + locate primitive moves.
`verifyClaims` is refactored to call `locateSpan`; its behavior is unchanged and
guarded by the existing generate tests. `score.ts`'s metric A imports the _same_
primitive. This closes the "pipeline says valid, scorer says invalid" divergence
the review flagged, and the dependency direction (shared leaf ← retrieval, shared
leaf ← evals) is exactly D8's.

## Data flow

```
golden.json + no-answer.json ──┐
                               ├─► eval:score CLI (real adapters | FAKE_AI offline)
indexed pg store + Workers AI ─┘        │  answerQuestion() per item
                                        ▼
                              outputs.ndjson  (id → GroundedAnswer + passages + route)   [committed]
                                        │
   loadCorpusText() (node) ──► Map<citation,text> ─┐
   FakeJudge ──────────────────────────────────────┤
                                        ▼           ▼
                 scoreGoldenSet(outputs, golden, noAnswer, { corpusText, judge })   [PURE]
                                        │
                                        ▼
                 Scorecard { retrieval, generation, refusal, counts, items }
                                        │
                                        ▼
                 scorecard.json  +  grouped printed summary
```

Capture (real adapters) is creds-gated and human-run — exactly like `eval:capture`
produced the 32 error-analysis traces. **Scoring is pure and deterministic.**
CI-safety comes from `score.test.ts` over inline fixtures, **not** from running the
CLI (same split as `validate:golden` is the gate, not `eval:capture`). The
committed `outputs.ndjson` lets `eval:score` re-derive `scorecard.json` offline.

**Honest landing condition:** the slice lands **CI-green without a live capture** —
scorers + seam + harness + tests are the deliverable. The committed real
`scorecard.json` is produced when `eval:score` is run against the indexed store +
Workers AI (a step the human triggers). On `FAKE_AI` the harness runs end-to-end
but the numbers prove wiring, not quality. `semanticFaithfulness` stays
illustrative until the real judge lands next slice — `scorecard.judge` records
which grader produced it.

## CLI (`eval:score`)

`pnpm run eval:score` (alias `tsx src/evals/eval-score.ts`), shaped like
`capture-traces.ts`:

- Selects adapters via the existing `select*` helpers (`FAKE_AI`/`*=fake` offline;
  `CLOUDFLARE_*` for real); defaults `DATABASE_URL` to the local `icc-hitl-pg`.
- Runs golden + no-answer questions through `answerQuestion()`; writes
  `evals/golden/outputs.ndjson`.
- `loadCorpusText()` + `new FakeJudge()` → `scoreGoldenSet` → writes
  `evals/golden/scorecard.json`; prints the grouped summary
  (`retrieval … | generation … | refusal precision/recall …`).
- **Not** in `pnpm check`.

## Project-doc updates

- **README** roadmap: check `Faithfulness + citation-span metrics`; add the
  `eval:score` line to local-dev.
- **CLAUDE.md** status line: record the scorers + scorecard landing; note Promptfoo
  - real judge as the remaining next slice.
- **DECISIONS.md** D5: append a "metrics/scorers landed" note (the deterministic
  metric set, the judge seam, the layer-grouped scorecard, the deferred real
  judge + before/after delta).
- **docs/evals.md**: point the Metrics section at the implemented scorers.
- **evals/golden/README.md**: note `scorecard.json` + `outputs.ndjson` provenance.

## Testing

`score.test.ts`, fixture-driven (no DB/creds/jsdom), each scorer + the aggregate:

- A faithful answer (all metrics pass).
- The **40-vs-15 unfaithful answer** — a literal regression test of metric C
  (contradiction → 0.0) drawn from `q-full-timeline-overview`.
- A missing-citation answer (B recall <1) and an over-citing answer (B precision
  <1) — distinct, per the review.
- An over-refused answerable item and a correct no-answer refusal and a
  should-have-refused item — E confusion matrix → precision/recall.
- A retrieved-at-rank-1 vs. not-retrieved case — F `citationRecall`/`citationMrr`.
- `FakeJudge` deterministic verdicts for D.

`text-match` gets its own `#/shared` unit test; the existing
`src/retrieval/generate/*.test.ts` guard the `verifyClaims` refactor. Everything
runs inside `pnpm check`.

## Alternatives rejected

- **LLM judge as the only faithfulness metric** — non-deterministic, creds-bound,
  and would miss the deterministic Cluster-C catch the golden set was built for.
  Rejected for the _core_; kept as the seam.
- **Citation-span checked against retrieved passages** — contaminates generation
  scoring with retrieval artifacts and contradicts `docs/evals.md`. Rejected in
  favor of enacted-corpus-text validation; passages serve metric F only.
- **Full before/after harness this slice** — pulls the explicitly-next-slice delta
  - a naive baseline forward. Rejected; full-pipeline scorecard only.
- **Duplicating the normalization fold in the scorer** — guarantees eventual
  pipeline/scorer divergence. Rejected in favor of the `#/shared` extraction.
- **Defer the judge seam (review's scope-pressure ordering)** — the seam is an
  interface + a fake (~free); no scope pressure justifies dropping the user's
  explicit decision. Kept.

## Open questions / risks

- **C's contradiction heuristic is bounded.** It reliably catches numeric+unit
  conflicts (the real failure); it is _not_ general NLI and may miss paraphrastic
  contradictions — which is the judge's (D) job. The spec states this boundary so
  the scorecard isn't read as a faithfulness guarantee.
- **`expectedFacts` coverage drives C's reach.** Facts without `expectedFacts`
  contribute nothing to C; the golden set's per-deadline facts cover the known
  traps. Widening coverage is a golden-set follow-on, not a scorer change.
- **`semanticFaithfulness` is fake until next slice** — recorded via
  `scorecard.judge`; do not headline it before the Gemini swap.
- **`relevanceFloor` stays OFF** (D5: distributions overlap). E measures the
  _current_ refuse guard; it does not tune it.
- **Committed artifacts stay small — Langfuse is the at-scale home (review).**
  `outputs.ndjson` + `scorecard.json` are the small offline snapshot for the ~44-item
  golden set (mirroring the committed `traces.ndjson`), kept in Git for reproducible
  offline scoring + inspection. They are **not** intended to scale indefinitely: D14
  already designates **Langfuse datasets/scores** as the store for evals at volume
  (and the deferred online tier), so if the golden set grows large the scaling path
  is "scores → Langfuse," not unbounded Git artifacts — a config move, not a redesign.

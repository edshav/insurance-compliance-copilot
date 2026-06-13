# Design — M3 slice 1: error-analysis on real traces (failure-mode clustering)

**Status:** approved (brainstorming) — pending implementation plan
**Date:** 2026-06-12
**Milestone:** M3 (Evals + hardening), first slice
**Related decisions:** D5 (error-analysis-first evals), D3 (full retrieval pipeline + complexity gate — the system under analysis), D8 (single package + domain folders + import-boundary rule), D11 (embedder bake-off deferred to D5), D12 (CA corpus)

## Goal

Execute the **error-analysis-first** discipline D5 mandates: run the current retrieval pipeline over a pool of real questions, **hand-cluster the failure modes** across 30–50 real traces, and turn that into a durable, queryable artifact that feeds the rest of M3. The output is not a one-off report — it is the first link in the chain `traces → labels → golden set → metrics → CI gate`, and the input that calibrates the tuning values D3/D11 deliberately deferred to D5 (relevance floor, retrieve depth, loop caps).

Per `docs/evals.md`: _review 20–50 real traces and cluster failure modes by hand **before** building any eval metric, then build metrics from what actually fails._ This slice is that review.

## Scope boundary

This slice produces **observations + human labels + a writeup** over the **current** pipeline (D3: contextual chunking → hybrid retrieve → rerank → generate-with-citations → refuse guard, behind the complexity gate). It explicitly does **not**:

- Build the **naive baseline** for the headline before/after number — that belongs to the later Promptfoo slice. Error-analysis runs on the pipeline you have.
- Build the **golden Q&A set** — the regulator-authored, DOI-sourced ground truth is the next slice. The question pool here is a hand-authored **bootstrap**, not the golden set.
- Build **metrics, scorers, or the CI gate** — those are encoded _from_ this slice's clusters, in later slices.
- Wire **OTel/Langfuse** tracing — `src/observability` stays absent; traces here are captured to a structured file, not emitted as spans. (The deferred online eval tier consumes Langfuse later; this offline pass does not need it.)

Keeping these lines clean is what keeps the slice honestly "error-analysis," not "evals infrastructure."

## Why a hand-authored bootstrap pool (and its honest caveat)

The golden set doesn't exist yet, and "real traces" in the error-analysis sense means **genuine pipeline runs** (real retrieval, real generation) — not necessarily regulator-sourced _questions_. So the questions are hand-authored, but they run through the **real** adapters.

Hand-authoring buys deliberate coverage: the pool is shaped so the 30–50 traces exercise the cheap path, the complex/loop path, and the refuse guard — random questions wouldn't guarantee that. The trade-off, recorded prominently in the report: **selection bias**. The failure **taxonomy** the pool surfaces is representative; the failure **rates** are not. The report leads with this; no rate is reported as if it were a population estimate.

A hard rule preserves the integrity of the manual pass: **question metadata is purely structural and says nothing about expected failures.** See `category` below.

## Real adapters are mandatory

Fake adapters (`FakeEmbedder` hash-vectors, `FakeReranker` index-order, `FakeGenerator` first-8-words) are semantically meaningless — traces from them cluster nothing real. The capture run that produces the committed `traces.ndjson` and `report.md` therefore runs against **real Workers AI** (`@cf/baai/bge-m3` embedder + `@cf/baai/bge-reranker-base` reranker + `@cf/meta/llama-3.1-8b-instruct` generator + the real loop reasoner) over a **real-embedded** pgvector index.

Practical preconditions (verified at implementation start):

- `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` available to the session.
- The local container up (`pnpm run db:up`) and real-indexed: `pnpm run index:corpus` run with the **real** embedder (no `EMBEDDER=fake`); `pnpm run db:migrate` / `pnpm run seed:register` are idempotent. The offline CLIs default their connection to that container (`nodePool()` → `127.0.0.1:5544`), so no `DATABASE_URL` is needed — only the Workers AI token.

Fake adapters remain in play for **one** purpose only: the offline harness-mechanics test (below), which proves the capture script emits well-formed traces without needing creds.

## Layout — code/data split

Mirrors the project's `src/ingest` (code) ↔ `corpus/` (data) convention.

```text
src/evals/                        # CODE — gets the D8 import-boundary lint entry
  schema.ts                       # Zod: FailureMode, BootstrapQuestion, CapturedTrace, TraceLabel, LabelsFile
  capture.ts                      # pure orchestration: (questions, deps) → CapturedTrace[]
  capture-traces.ts               # CLI entry (pnpm run eval:capture): argv guard, pool + git provenance, write ndjson
  load.ts                         # typed loaders/validators for questions.json / traces.ndjson / labels.json
  schema.test.ts                  # schema round-trip + validates committed questions.json / labels.json (fixed point)
  capture.test.ts                 # harness mechanics offline (fake adapters → well-formed CapturedTrace[])

evals/error-analysis/             # DATA
  questions.json                  # hand-authored bootstrap pool (oxfmt-gated JSON)
  traces.ndjson                   # capture output — one CapturedTrace per line (NDJSON; NOT oxfmt-managed)
  labels.json                     # human annotations (oxfmt-gated JSON)
  report.md                       # the graded writeup — clusters, counts, tuning recommendations
```

Two deliberate format choices:

- **`traces.ndjson` is NDJSON and intentionally not oxfmt-managed**, because it is an append-style **execution artifact**, not a hand-authored data file. One JSON object per line keeps it greppable / `jq`-able / `tail`-able as run counts grow (30 → 100 → 200), and per-line diffs stay readable. `questions.json` and `labels.json` are hand-authored reference/annotation data and stay oxfmt-gated. Implementation adds `evals/error-analysis/traces.ndjson` (or `**/*.ndjson`) to oxfmt's ignore so `oxfmt --check` is satisfied.
- **`src/evals → src/retrieval`** is the only cross-domain import (the harness calls `answerQuestion`, the provider selectors, and the pg pool). That is the correct dependency direction — evals sits above retrieval — and gets an explicit `.oxlintrc.json` boundary-rule entry.

## Schemas (`src/evals/schema.ts`)

```ts
type FailureMode =
  | 'wrong-passage' // retrieved/cited a different section than the one that controls
  | 'right-passage-wrong-citation' // correct passage surfaced, but the emitted citation is mislabeled
  | 'hallucinated-subsection' // cited a subsection that isn't in the passage/corpus
  | 'incomplete-answer' // citation(s) correct, but the answer omits part of what was asked
  | 'should-have-refused' // answered when no retrieved passage supports it
  | 'over-refused' // refused when the corpus does support an answer
  | 'other' // open escape hatch — modes the enum didn't predict

type QuestionCategory =
  | 'single-section' // single-subsection lookup; expected cheap path
  | 'multi-section' // cross-reference / multi-clause; expected to engage the loop
  | 'no-answer' // adversarial — no supporting passage in the CA claims-handling corpus
  | 'register-clause' // maps to an acmeRegister clause; ties analysis to the workbench loop

type BootstrapQuestion = {
  id: string // stable slug, e.g. 'q-ack-timeline'
  text: string
  category: QuestionCategory // STRUCTURAL only — never names an expected failure (anti-bias)
  targetCitations: string[] // labeling reference (NOT the golden set); [] for no-answer
  note?: string // authoring rationale; must not predict a FailureMode
}

type CapturedTrace = {
  traceId: string // == questionId for this slice
  questionId: string
  question: string
  provenance: {
    capturedAt: string // ISO timestamp
    corpusCommit: string // git HEAD short sha at capture — pins corpus + index version in the trace itself
    adapters: {
      embedder: string
      reranker: string
      generator: string
      loopReasoner: string
    } // real vs fake, self-documenting
  }
  route: {
    complexity: 'cheap' | 'complex'
    signals: string[]
    iterations: number
  }
  answer:
    | {
        kind: 'answered'
        text: string
        claims: {
          text: string
          citation: string
          quote: string
          chunkId: string
        }[]
      }
    | { kind: 'refused'; reason: string; detail?: string }
  passages: {
    chunkId: string
    citation: string
    heading: string | null
    rerankScore: number
    sourceUrl: string
    text: string
  }[]
  error?: string // pipeline threw for this question — itself a finding; batch does not abort
}

type TraceLabel = {
  traceId: string
  modes: FailureMode[] // MULTI-label; [] = a correct trace (the denominator is kept, not discarded)
  severity: 'low' | 'medium' | 'high'
  note: string // the human observation behind the label
}

type LabelsFile = {
  labeledAt: string
  labeler: 'human' // encodes the error-analysis-first principle in the artifact, not just the prose
  capture: string // pointer to the traces.ndjson run this labels (filename + corpusCommit)
  labels: TraceLabel[]
}
```

Notes:

- `category` is **structural**, deliberately decoupled from `FailureMode`. The labeler reading a question sees how it's _shaped_ (single vs multi-section, answerable vs no-answer), never which failure to expect — so the labels can't be "the failures we planted." `expectation` was dropped as redundant: answerability is `category !== 'no-answer'` and `targetCitations.length > 0`.
- `targetCitations` is a **reference for judging citation correctness**, not failure prediction and not the golden set. The golden-set slice replaces it with regulator-authored DOI citations.
- `modes: []` records **correct** traces as data — keeping the denominator so later before/after comparisons have a baseline.
- `provenance.adapters` + `provenance.corpusCommit` make each trace self-document its run, so the report's credibility ("these are real-adapter traces against corpus X") is checkable per-row, not asserted in markdown.

## The bootstrap question pool (`questions.json`)

**Target size: 30 minimum, 50+ preferred.** Start at ≥30; during the manual pass, if new failure modes keep surfacing, expand toward 50–60 until clusters stabilize (the rerank-score distributions need enough mass to say anything real about relevance-floor calibration). This honors D5's "20–50" as a floor-and-stretch, not an artificial ceiling.

Composition (by `category`, engineered for taxonomy coverage — _not_ rate representativeness):

- **`single-section`** — single-subsection lookups exercising the cheap path and citation precision. E.g. _"How many days does an insurer have to acknowledge notice of a claim?"_ → `10 CCR §2695.5(e)(1)`.
- **`multi-section`** — cross-reference / multi-clause questions that should engage the complexity gate and loop. E.g. _"What must a claim denial contain, and within what timeframe?"_ → `§2695.7(b)(1)` + `§790.03(h)(13)`. (Designed to surface `incomplete-answer` and loop/depth effects.)
- **`no-answer`** — adversarial questions with no supporting passage in the CA claims-handling corpus (e.g. life-reserve calculation, another state's rule, an auto-physical-damage appraisal specific not in §2695). Probe the refuse guard from both sides (`should-have-refused` and `over-refused`).
- **`register-clause`** — questions a reviewer asks that map to the six `acmeRegister` clauses (ack-timeline, comms-response, accept-deny-window, denial-basis, payment-timeline, fraud-referral), tying error-analysis to the real workbench loop.

Numeric reserve/calculation questions are **excluded** from the scored eligibility (per `docs/evals.md`); at most one or two may be captured purely as boundary observations, clearly marked, never scored.

## Data flow

```text
evals/error-analysis/questions.json        ← hand-authored bootstrap pool (committed; oxfmt-gated)
   │  pnpm run eval:capture  (src/evals/capture-traces.ts)
   │    selectEmbedder/Reranker/Generator/LoopReasoner  → REAL Workers AI
   │    answerQuestion(query, deps) per question (try/catch per item)
   │    stamp provenance: capturedAt, corpusCommit (git rev-parse), adapter ids
   ▼
evals/error-analysis/traces.ndjson         ← one CapturedTrace per line (committed; NOT oxfmt-managed)
   │  MANUAL human pass (the irreducible D5 step) — read every trace, assign modes[]
   ▼
evals/error-analysis/labels.json           ← human annotations (committed; oxfmt-gated; labeler: 'human')
   │  synthesize: tally modes from labels, quote representative traces, derive tuning recs
   ▼
evals/error-analysis/report.md             ← the graded writeup
   │  feeds
   ▼
DECISIONS.md D5 (findings subsection)  +  README roadmap box  +  later M3 slices
```

## The capture harness (`src/evals/capture.ts` + `capture-traces.ts`)

- `capture.ts` exports a pure `captureTraces(questions, deps)` that maps each question through `answerQuestion`, projecting the `AgenticResult` (`{ answer, passages, route, iterations }`) into a `CapturedTrace`. Each question is wrapped in try/catch: a throw is recorded as `error` on that trace and the batch continues — a partial capture is fine, and a question that throws is itself a finding.
- `capture-traces.ts` is the CLI entry (`pnpm run eval:capture`), following the established `index-corpus.ts` pattern exactly: `import.meta.url === pathToFileURL(process.argv[1]).href` guard, `nodePool()` + try/finally `pool.end()` (`nodePool` defaults the connection to the local `icc-hitl-pg` container, so no `DATABASE_URL` is needed), `selectX()` provider selection (real by default; honors the `*=fake` env switches). It reads the corpus commit via `git rev-parse --short HEAD`, writes `traces.ndjson`, and prints a summary: `n captured / n answered / n refused / n errored`, and the cheap↔complex route split.
- No labeling CLI — the labeling pass is human (me, this session), hand-filling `labels.json` by reading the traces. Keeping it manual _is_ the D5 discipline.

## The report (`report.md`)

Structure:

1. **Run provenance** — adapters (proving real), `corpusCommit`, date, question count, route split.
2. **Methodology + the selection-bias caveat** — front and center: taxonomy representative, rates not.
3. **Failure taxonomy with counts** — tallied from `labels.json` (multi-label, so counts can sum past the trace total; the correct-trace denominator is stated).
4. **Per cluster** — definition, count, 2–3 representative trace excerpts (quoted), root-cause hypothesis.
5. **Tuning recommendations** against the D5-deferred knobs — relevance-floor calibration (from observed rerank scores on supported vs unsupported hits), retrieve depth (`denseK`/`sparseK`/`finalK`), loop `maxIterations`/`contextCap`, refuse-guard calibration. Honest where the small pool can't finalize a value (e.g. the embedding-model/dimension bake-off of D11 still needs the golden set).
6. **Handoffs** — what the golden-set slice should encode, what scorers the metrics slice should implement, and which **deduplicated, follow-up-selected** traces become **candidate** regression seeds (not every raw trace — 20 identical `wrong-passage` traces collapse to one seed).

## Project-doc updates

- **DECISIONS.md D5** — append a dated _Error-analysis findings_ subsection: the clusters + counts summary, the explicit statement that **labeling stays human-assigned** (no automated judging — that's the deferred online tier's job), which deferred tuning values this pass **resolves** vs. **leaves deferred pending the golden set**, and the regression-seed policy: _every labeled failure selected for follow-up becomes a **candidate** regression seed, after cluster-level dedup._
- **README** — check the roadmap box `[x] Error-analysis on real traces (20–50, failure-mode clustering)`.
- **CLAUDE.md** — one status-line touch noting `src/evals` now exists and M3's first slice has landed.

## Testing

- **`capture.test.ts`** — runs `captureTraces` over a 2–3 question mini-pool on **fake** adapters; asserts each result parses against the `CapturedTrace` Zod schema and that a thrown pipeline error is captured as `error` (not propagated). Proves harness mechanics with no creds; runs in CI / `pnpm check`.
- **`schema.test.ts`** — round-trips each Zod schema, and validates the **committed** `questions.json` and `labels.json` against `BootstrapQuestion[]` / `LabelsFile`, plus a referential check that every `labels[].traceId` exists in `questions.json`. Keeps the data artifacts a fixed point, like the corpus validators.
- The **real capture is the manual session run**, not an automated test — it needs creds + a real index. Its output (`traces.ndjson`, `labels.json`, `report.md`) is committed and is itself the evidence.

## Alternatives rejected

- **Prose-only report (Approach A)** — clusters live only in markdown; "every failure → stored regression case" stays an informal promise, and you can't re-tally label distributions after a pipeline change. Rejected: a queryable `labels.json` keyed by `traceId` is the join that makes the before/after delta computable for free and feeds downstream slices.
- **LLM-assisted auto-clustering (Approach C)** — a judge pre-labels traces, human corrects. Rejected: it inverts error-analysis-first — the discipline exists so a human _discovers_ modes you wouldn't pre-specify; an auto-labeler pre-imposes a taxonomy and launders the manual review that _is_ the deliverable. Noted as the direction the deferred **online eval tier** takes later, not now.
- **`probes: FailureMode[]` on each question** — annotating a question with its expected failure. Rejected: confirmation bias baked into the dataset; replaced by the outcome-neutral `category`.
- **Fake adapters for the real run** — rejected: semantically meaningless retrieval/generation; would cluster nothing real. Fake is retained only for the offline mechanics test.

## Open questions / risks

- **Pool may under-power relevance-floor calibration.** Mitigation: the 30→50+ stretch, and the report states floor calibration as a _recommendation with a confidence note_ rather than a finalized value if the supported/unsupported rerank-score distributions don't separate cleanly.
- **Corpus is small (CA §790.03 + 10 CCR §2695, ~251 chunks).** Some failure modes (e.g. cross-corpus confusion) can't appear until NY is added; the report scopes its taxonomy to what this corpus can exhibit.

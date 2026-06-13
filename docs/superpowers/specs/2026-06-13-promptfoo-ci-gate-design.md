# Promptfoo CI gate + naive→full before/after delta — design

**Status:** approved-pending-spec-review · **Date:** 2026-06-13 · **Milestone:** M3, slice 4
**Implements:** the README roadmap line _"Promptfoo CI gate (before/after delta on this corpus)"_; D5 (eval gate, error-analysis-first) + D14 (Promptfoo as the CI eval runner).

## 1. Goal & scope

Wire the landed golden-set scorers into a **CI quality gate** via Promptfoo, and produce the project's **headline before/after number** — a measured _naive retrieval → full pipeline_ delta on the California corpus.

**In scope (this slice):**

- The Promptfoo gate: a custom **replay provider** + per-item **custom JS assertions** (thin wrappers over the existing `src/evals/score.ts` scorers) + the `promptfoo/promptfoo-action` GitHub Action with a `fail-on-threshold` gate.
- The **naive baseline** and the measured **naive→full delta** (the headline number).
- A **frozen-capture / refresh-job** split: a deterministic, secret-free per-PR gate over committed captures, and a separate secrets-bearing job that re-runs the real pipeline to refresh the captures + recompute the delta.

**Explicitly deferred (not this slice):**

- Replacing `FakeJudge` with a **real Gemini grader**. The `Judge` seam stays; `FakeJudge` (deterministic) remains the semantic-faithfulness grader so CI is hermetic. Real Gemini is a small follow-up wiring behind the existing seam.
- The other M3 items (OTel→Langfuse tracing, rate limiting; TanStack AI streaming).

## 2. Background / current state

- **Scorers (landed, D5 slice 3):** `src/evals/score.ts` exposes pure per-item scorers — `scoreCitationSpan`, `scoreCitationAccuracy`, `scoreFactFaithfulness`, `scoreSemanticFaithfulness` (behind the `Judge` seam), `scoreRetrieval`, `classifyRefusal` — each returning `MetricScore = { pass, score, reason }`. `scoreGoldenSet(outputs, golden, noAnswer, { corpusText, judge })` aggregates them into a layered `Scorecard` (`retrieval`/`generation`/`refusal`/`counts`). `DEFAULT_THRESHOLDS` is centralized and described in D5 as "Promptfoo/D5-overridable."
- **Capture (landed):** `eval:score` (`src/evals/eval-score.ts`) runs golden+no-answer through `answerQuestion(…, { retrieve, generate, reasoner })`, writes `evals/golden/outputs.ndjson`, and scores it → `evals/golden/scorecard.json`. Loaders `loadGolden`/`loadNoAnswer`/`loadGoldenOutputs`/`loadCorpusText` are node-only (kept out of the `#/evals` barrel per D11).
- **Pipeline entrypoint:** `answerQuestion` (cheap/agentic gate-aware) over `retrieve` (hybrid: dense + sparse + RRF + rerank) and `generateAnswer` (with the refuse guard). `denseSearch(pool, queryVec, k, embedder)` exists as a lower-level dense-only KNN.
- **Store:** `embeddings(chunk_id, embedder, dim, vec, …)` keyed `PRIMARY KEY (chunk_id, embedder)`; `chunks` holds `context_prefix`, `body`, `embedding_input` as **separate** columns; the FTS tsvector is generated from `embedding_input`. The chunk artifact (`corpus/ca/chunks/*.json`, 227 chunks) likewise separates `contextPrefix`, `text` (body), and `embeddingInput` (= prefix+body).
- **CI (current):** `.github/workflows/ci.yml` runs one `checks` job (`pnpm check`) + a `build`. No eval job yet.
- **Promptfoo:** not yet a dependency; no config exists. Verified current API: custom JS/TS assertion is `(output, context) => GradingResult` (`{ pass, score, reason, componentResults? }`) with `context.vars`; custom provider is `(prompt, context) => { output }`; `promptfoo/promptfoo-action@v1` takes `config`, `github-token`, provider keys, and `fail-on-threshold` (a **pass-rate %**), and posts a PR before/after comment.

## 3. Architecture — the shared-scorer spine

The per-item scorers in `score.ts` are the **single source of scoring truth**. Two consumers call them; neither re-implements a metric, so the gate and the scorecard can never disagree.

```
                  per-item scorers  (src/evals/score.ts)  ◄── single truth
            scoreCitationSpan · scoreCitationAccuracy · scoreFactFaithfulness
            scoreSemanticFaithfulness · scoreRetrieval · classifyRefusal
                         ▲                                   ▲
        ┌────────────────┘                                   └────────────────┐
  scoreGoldenSet → Scorecard + delta                    Promptfoo assertions
  (eval:delta / eval:scorecard)                         (src/evals/promptfoo/assert.ts)
  • measures, real pipeline                             • verifies a frozen capture
  • refresh job, secrets                                • per-PR gate, deterministic, no secrets
```

**Frozen vs. live, made explicit.** The committed capture freezes **pipeline outputs** (answer text, claims, passages, citations). The gate applies the **scorers and golden expectations live** at CI time. So a scorer change is reflected immediately and correctly (re-scoring frozen outputs with new code is the gate working). What can go _stale_ is the frozen half — pipeline outputs vs. the pipeline code that produced them, and vs. the golden data they answer — which the staleness guard (§7) protects.

## 4. The naive baseline & the before/after delta

**Definition (chosen): "true naive, same guard."** The naive baseline embeds **body-only** text (no contextual prefix) and retrieves **dense-only top-k** (no BM25, no RRF, no rerank, no agentic loop), then routes through the **same** `generateAnswer` + refuse guard. The only variables between baseline and full are the retrieval-stack layers (contextual chunking, hybrid+RRF, rerank, loop), so the delta isolates that stack's lift.

**Naive index = same table, distinct embedder id (no migration).** The `embeddings` table is keyed `(chunk_id, embedder)`, so the naive index is a second set of rows under a descriptive id that names the **index axis** (what's embedded), not the strategy:

```
naiveEmbedderId(e) = `${e.id}-body`     // e.g. "@cf/baai/bge-m3-body"
```

The full index keeps the model id `@cf/baai/bge-m3` (fixed by the retrieve path). The naive index embeds `chunk.text` (body) instead of `chunk.embeddingInput` (prefix+body). The retrieval-strategy axis (dense-only) is named by the `naiveRetrieve` function, not the id.

**Components:**

- `src/retrieval/retrieve/naive.ts` — `naiveRetrieve(pool, embedder, query, k): Promise<FusedHit[]>`: embeds the query (`mode: 'query'`), calls `denseSearch(pool, vec, k, naiveEmbedderId(embedder))`, and maps `SearchHit[]` → `FusedHit[]` (synthesize `rank`/`rerankScore` so it drops into `generateAnswer` unchanged). Exported from `#/retrieval`. `naiveEmbedderId` lives beside it and is exported.
- `src/retrieval/index-corpus.ts` — a `--naive` mode (and `pnpm run index:corpus:naive`) that embeds `chunk.text` and upserts **only** the naive `embeddings` rows under `naiveEmbedderId`. It does **not** touch the `chunks` table (already populated by the normal index; the FK `embeddings.chunk_id → chunks.chunk_id` is satisfied). A focused embeddings-only upsert is used (no chunk re-write).
- `src/evals/eval-delta.ts` (`pnpm run eval:delta`) — runs golden+no-answer through **full** (`answerQuestion`) and **naive** (`naiveRetrieve` → `generateAnswer` → same guard), writes `evals/golden/outputs.ndjson` (full, the canonical capture the gate replays) + `outputs.naive.ndjson`, scores both via `scoreGoldenSet` (with `FakeJudge`, this slice), and emits the existing `scorecard.json` (full) plus `scorecard.naive.json` and `delta.json` (full − naive per metric). This is the **headline number**, measured on this corpus. Reuses a shared `captureBaseline()` helper extracted from `eval:score`. **No artifact rename:** `outputs.ndjson`/`scorecard.json` stay the canonical full capture (back-compat with the landed `eval:score`, the loaders, and the README); the naive run only adds `*.naive.*` + `delta.json`.

The naive index runs only in the refresh job (it needs the real embedder for a meaningful number); the per-PR gate never builds it.

## 5. The Promptfoo gate

- **`promptfooconfig.yaml`** (repo root, Promptfoo convention) referencing the provider, the test generator, and `defaultTest` thresholds.
- **Replay provider** — `src/evals/promptfoo/provider.ts`: a custom provider that loads the committed `outputs.ndjson` once and returns the captured output for the test's item, **keyed by `context.vars.id`** (not question text). Deterministic, no LLM, no secrets. **Replay-only (no live mode):** the real pipeline runs through the `eval:delta` Node CLI, not Promptfoo, so a live Promptfoo provider has no caller in this slice — it's omitted (YAGNI), to be added as a separate `provider.live.ts` file (not an env branch) if a future slice needs Promptfoo to drive the live pipeline. This is a conscious narrowing of D14's "pipeline as a custom provider": the frozen-capture gate (the user's chosen CI model) replays rather than runs live, and `eval:delta` is where the real pipeline executes (recorded in the DECISIONS note, §8).
- **Test generator** — `src/evals/promptfoo/tests.ts`: emits one Promptfoo test per golden item (`vars`: `id`, `question`, `requiredCitations`, `expectedFacts`, `referenceAnswer`, `expectedBehavior: 'answer'`) and per no-answer item (`vars`: `id`, `question`, `expectedBehavior: 'refuse'`).
- **Assertions** — `src/evals/promptfoo/assert.ts`: thin `type: javascript` wrappers that call the `score.ts` scorers and return the `MetricScore` verbatim as a `GradingResult`.
  - Answerable items: citation-span, citation-accuracy, fact-faithfulness, semantic-faithfulness (FakeJudge), and a "did not over-refuse" check (`classifyRefusal` → must not be a wrong refusal).
  - No-answer items: "refused correctly" (`classifyRefusal`).
  - Corpus text for span checking comes from `loadCorpusText()`; the judge is `FakeJudge` (deterministic).
  - Each assertion carries a Promptfoo `metric:` tag (`citation-span` / `citation-accuracy` / `fact-faithfulness` / `semantic-faithfulness` / `refusal`) so the report shows **per-metric pass rates**, not just one global number. This is visibility only — gating is still the single `fail-on-threshold` (see §10 for why per-metric _floors_ are deferred).
  - **Module resolution:** these files live under `src/evals/promptfoo/` and import the scorers via **relative** paths (`../score`), sidestepping any `#/*`-alias resolution question under Promptfoo's loader. A 10-line smoke run validates Promptfoo executes the TS files before the rest is built (§9).
- **Threshold = a regression floor, three numbers recorded.** Per D5 ("set from error-analysis, not guessed"), `fail-on-threshold` is seeded from the **measured current pass rate minus a small margin** — not an aspirational absolute (the known over-refusal failure mode means today's pipeline fails many answerable assertions; an absolute target would red-wall the gate from day one). The spec and the delta artifact record three explicitly labeled values:
  - `gateFloor` — the CI cutoff (what `fail-on-threshold` uses).
  - `current` — the measured pass rate / per-layer scores at capture time.
  - `target` — a documented aspiration, explicitly **non-measured** (a stated goal, not a guessed number). Ratcheted toward as the pipeline improves.
- **Set-level vs per-item.** `fail-on-threshold` is a per-test pass-rate, so the gate expresses refusal as per-item correctness assertions (`classifyRefusal`); the **set-level** refusal precision/recall and retrieval recall/MRR stay in the `Scorecard` artifact (§6), computed by the same `classifyRefusal`/`scoreRetrieval`.
- **`pnpm run eval:gate`** = `npx promptfoo eval -c promptfooconfig.yaml` for local runs.

## 6. CI wiring

Three additions, each matched to determinism/secret constraints:

1. **`evals` gate job** (new, in `ci.yml`, separate from the hermetic `checks` job): runs `promptfoo/promptfoo-action@v1` with `config: promptfooconfig.yaml`, `fail-on-threshold: <gateFloor>`, `force-run: true`, `github-token` (best-effort PR comment). **No provider API keys** (replay + FakeJudge) → deterministic and **fork-safe**; on fork PRs only the cosmetic PR comment degrades, never the pass/fail.
2. **`eval:scorecard` diagnostic step** (in the `evals` job, deterministic, no secrets): re-scores the **frozen** `outputs.ndjson` via `scoreGoldenSet(loadGoldenOutputs(), golden, noAnswer, { corpusText, judge: FakeJudge })` → a layered `retrieval`/`generation`/`refusal` card written to the **GitHub job summary** and uploaded as a `scorecard.gate.json` artifact. So a red PR shows _which layer dropped_, not just "threshold failed." Under normal operation this card **matches** the committed `scorecard.json` — same frozen outputs, same `FakeJudge`, same scorers. A **divergence is itself a signal**: it means the scoring code (`score.ts` logic, `DEFAULT_THRESHOLDS`, or the aggregation in `scoreGoldenSet`) has evolved since the last refresh, which is the "scoring changed → re-baseline `gateFloor`" case in §7.1, not a capture-staleness case. The diagnostic step is the cheapest place to notice it.
3. **Refresh workflow** (`.github/workflows/eval-refresh.yml`, `workflow_dispatch` + optional schedule): carries Cloudflare secrets, brings up Postgres (service container), indexes **full + naive** (`index:corpus`, `index:corpus:naive`), runs `eval:delta`, and commits the refreshed `outputs.*.ndjson` / `scorecard.*.json` / `delta.json`. This is the only place real LLMs run. (Real Gemini judge, when wired later, plugs in here.)

The `checks` job and the validation pipeline in `package.json` are unchanged except for the new staleness vitest (§7), which runs inside `pnpm check`. The README "CI" section's "pipeline lives in package.json, never duplicated in YAML" rule is preserved — the gate's logic is the Promptfoo config + assertions (code), not YAML.

## 7. Staleness guard

The frozen capture must not silently drift from the code/data that defines its meaning. The refresh run writes a sidecar `evals/golden/capture-meta.json` (NDJSON has no meta slot of its own) recording:

- `goldenHash` — content hash of `golden.json` + `no-answer.json`.
- `pipelineHash` — content hash of `src/retrieval/**/*.ts` **excluding `*.test.ts`**. Scoped precisely to the capture's call graph: `eval:delta` produces the outputs through `#/retrieval` only (`answerQuestion` / `retrieve` / `naiveRetrieve` / `generateAnswer` / `providers.ts` / the store), never through `#/server` — so **`src/server` is excluded** (it can't change the capture). Test files are excluded (they don't affect outputs). This is a deliberate **superset** of the exact transitive closure (the whole `src/retrieval` source, not a curated function list): a curated list risks a **false negative** — a helper edit that silently changes outputs but isn't in the list — whereas the cost of a **false positive** (a comment/log/refactor that trips the guard) is only a no-op refresh that re-confirms identical outputs. Safety bias toward over-triggering is intentional and documented.
- `capturedAtSha` + `capturedAt` (ISO) — the git SHA and timestamp of the refresh run (human-readable provenance).

A vitest in `pnpm check` recomputes `goldenHash` and `pipelineHash` from the working tree and **fails** if either differs from `capture-meta.json`, with: _"the frozen capture is stale vs {golden data | pipeline code}; run the refresh job (`eval-refresh`) and commit the updated captures."_

**Deliberately not fingerprinted:** scorer-version. Scorers run **live** at gate time, so a scorer change re-scores the frozen outputs immediately and correctly; fingerprinting them would force needless refreshes and falsely imply the capture encodes verdicts. (Capture shape is separately guarded by `GoldenOutput`-schema validation on load.)

### 7.1 Maintaining the gate — two distinct remedies

A red gate has **two causes with two different fixes**, and conflating them produces the "refresh doesn't help, still red" loop:

- **Outputs changed** (a pipeline edit under `src/retrieval`, or a golden-data edit). `pipelineHash`/`goldenHash` drift → the staleness vitest fails first. **Remedy: refresh the capture** (the `eval-refresh` workflow), then commit the new `outputs.*`/`scorecard.*`/`delta.json`/`capture-meta.json`. Re-baseline `gateFloor` if the new measured pass rate moved.
- **Scoring changed** (a scorer-logic edit, a `DEFAULT_THRESHOLDS` change, or intentionally raising the bar). Outputs are **unchanged**, so `pipelineHash` does **not** drift and the staleness guard stays green — but the live scorers now judge the same frozen outputs differently, so the gate's pass rate can drop below `gateFloor`. **Remedy: re-baseline `gateFloor` in the _same_ PR** (a capture refresh would regenerate identical outputs and not help — this is exactly the reviewer's loop, and re-baselining, not refresh, is the correct break). Lowering `gateFloor` to the new measured rate is an explicit, reviewable acknowledgement that the bar moved; raising the bar deliberately means the floor moves up with it.

**Ownership / fork PRs.** Refresh needs Cloudflare secrets, so it runs only via the `eval-refresh` workflow a maintainer can dispatch. A pipeline-changing PR from a fork (no secrets) will trip the staleness guard with no way to refresh itself; the guard's failure message says so, and a **maintainer runs `eval-refresh` against the PR branch** (or re-captures and pushes) to green it. This is acceptable for the project's scale; it is called out so the workflow isn't a surprise.

## 8. Files

**New**

- `src/retrieval/retrieve/naive.ts` — `naiveRetrieve`, `naiveEmbedderId` (+ barrel export in `src/retrieval/index.ts`).
- `src/retrieval/retrieve/naive.test.ts` — fake-embedder unit test (dense-only, body-only id).
- `src/evals/eval-delta.ts` — the delta CLI; shared `captureBaseline()` helper.
- `src/evals/promptfoo/provider.ts` — replay provider (id-keyed).
- `src/evals/promptfoo/assert.ts` — per-item assertion wrappers.
- `src/evals/promptfoo/tests.ts` — Promptfoo test generator from golden+no-answer.
- `src/evals/promptfoo/assert.test.ts` — assertion wrappers on frozen-output fixtures.
- `src/evals/eval-scorecard.ts` — deterministic re-score of the frozen capture → layered card (CI diagnostic).
- `src/evals/capture-staleness.test.ts` — the staleness vitest (runs in `pnpm check`).
- `promptfooconfig.yaml` — gate config.
- `.github/workflows/eval-refresh.yml` — refresh workflow (secrets, Postgres, full+naive index, `eval:delta`, commit).
- `evals/golden/outputs.naive.ndjson`, `scorecard.naive.json`, `delta.json`, `capture-meta.json` — new artifacts (committed by the refresh run; small, per D14). The existing `outputs.ndjson` / `scorecard.json` (full) are refreshed in place, not renamed.

**Edited**

- `src/retrieval/index-corpus.ts` — `--naive` mode + embeddings-only upsert helper.
- `src/evals/eval-score.ts` — extract `captureBaseline()`; keep behavior (writes `outputs.ndjson`).
- `src/evals/index.ts` / `src/retrieval/index.ts` — barrel exports as needed (node-only eval glue stays out of the `#/evals` barrel).
- `package.json` — `promptfoo` devDependency; scripts `eval:gate`, `eval:delta`, `eval:scorecard`, `index:corpus:naive`.
- `.github/workflows/ci.yml` — the `evals` gate job + diagnostic step.
- `README.md` — check the roadmap box; add the measured before/after number + a "regression floor vs target" note; document `eval:gate`/`eval:delta`.
- `docs/evals.md` — the gate mechanics, the frozen-capture/refresh split, the three-number threshold, the measured delta.
- `DECISIONS.md` — status note under D5/D14 recording the slice: naming on the index axis (`-body`); the **frozen-capture replay gate as a conscious narrowing of D14's "pipeline as a custom provider"** (the gate replays; the real pipeline runs in `eval:delta`; a live Promptfoo provider is deferred YAGNI); floor≠target triad; staleness via golden+pipeline hashing (not scorer-version); FakeJudge retained, Gemini deferred; per-metric hard floors deferred.
- `CLAUDE.md` — M3 status line.

## 9. Testing & rollout order

1. **Spike (de-risk first):** add `promptfoo` dep; a minimal `promptfooconfig.yaml` + one trivial TS assertion + the replay provider over a tiny fixture; confirm `npx promptfoo eval` executes the TS files and resolves relative imports. If Promptfoo can't load TS, fall back to `.js` assertion/provider files (or a thin JS shim that imports the compiled/`tsx`-run scorer) — decided here, before building out.
2. **Naive path:** `naiveRetrieve` + `naive.test.ts` (fake embedder, deterministic); `index:corpus --naive` against the local container (`EMBEDDER=fake`).
3. **Delta:** `eval:delta` offline (`FAKE_AI=1`, `*=fake`) end-to-end → both captures + `delta.json`; assert the artifact shape.
4. **Gate:** test generator + assertion wrappers + `assert.test.ts` on frozen-output fixtures (deterministic); `eval:gate` locally green; seed `gateFloor` from the measured `current`.
5. **Staleness:** `capture-staleness.test.ts`; verify it fails when golden/pipeline hashes drift and passes otherwise.
6. **CI:** `evals` job + diagnostic step; `eval-refresh.yml`. Confirm the gate is green on a clean capture and red when an assertion regresses.
7. **Docs/decisions** updated; `pnpm check` green.

All per-PR-path tests are deterministic and run inside `pnpm check` / the secret-free `evals` job. Real-LLM execution is confined to the manual refresh workflow.

## 10. Risks

- **Promptfoo TS loading / `#/*` alias** — mitigated by relative imports + the §9.1 spike + a JS-shim fallback.
- **`fail-on-threshold` is a _global_ pass-rate, not per-metric** — a single axis can collapse (e.g. every refusal check failing) while the overall rate stays above the floor, hiding a real regression. Mitigated, not yet fully closed: per-metric `metric:` tags (§5) and the layered diagnostic scorecard (§6.2) make axis-level degradation **visible** on every run; per-metric **hard floors** (a separate `fail-on-threshold` per metric group) are deliberate **future work**, not built now — the corpus is small and the current single floor is honest about that. Tracked as a follow-up once the numbers stabilize.
- **Capture staleness** — guarded (§7); the failure message points at the refresh job.
- **Fork-PR secrets (future public repo)** — the gate is secret-free by design; only the cosmetic PR comment degrades.
- **Threshold mis-set as a target** — the explicit `gateFloor`/`current`/`target` triad (§5) prevents conflating the floor with the goal.

# Error-Analysis Report — CA Claims-Handling Corpus, Current Pipeline

> **Labeling provenance:** the failure-mode labels in [`labels.json`](labels.json) were AI-drafted from the traces, then **reviewed and attested by the human labeler** (`labeler: "human"`) — the design's error-analysis-first discipline keeps the judgment human-owned (no automated judging in the pipeline; that is the deferred online tier's job).

First M3 slice (D5 error-analysis-first). Hand-clustered failure modes over **32 real-adapter traces** of the current retrieval pipeline, to calibrate the tuning values D3/D11 deferred to D5 and to seed the golden set / metrics slices.

Artifacts: [`questions.json`](questions.json) (pool) → [`traces.ndjson`](traces.ndjson) (capture) → [`labels.json`](labels.json) (human labels) → this report.

---

## 1. Run provenance

|                          |                                                                            |
| ------------------------ | -------------------------------------------------------------------------- |
| **Embedder**             | `@cf/baai/bge-m3` (real Workers AI)                                        |
| **Reranker**             | `@cf/baai/bge-reranker-base` (real)                                        |
| **Generator**            | `@cf/meta/llama-3.1-8b-instruct-fast` (real)                               |
| **Loop reasoner**        | `@cf/meta/llama-3.1-8b-instruct-fast` (real)                               |
| **Corpus / code commit** | `ea5bae9`                                                                  |
| **Index**                | local `icc-hitl-pg` pgvector, 227 chunks embedded under `@cf/baai/bge-m3`  |
| **Questions**            | 32 (10 single-section · 8 multi-section · 8 no-answer · 6 register-clause) |
| **Route split**          | cheap 31 · complex 1                                                       |
| **Outcomes**             | answered 1 · refused 31 · errored 0                                        |

Every trace's `provenance.adapters` records these real model ids per-row — the "real-adapter" claim is checkable, not asserted. (The original `@cf/meta/llama-3.1-8b-instruct` was deprecated by Cloudflare on 2026-05-30; the project moved to the `-fast` successor — see DECISIONS D5 / the fix commit. The analysis below is of the `-fast` cheap-path model, which is what the architecture now specifies.)

## 2. Methodology + selection-bias caveat

Questions are a **hand-authored bootstrap pool**, not the golden set, run through the **real** adapters. They were shaped for taxonomy coverage (cheap path, loop path, refuse guard from both sides, register-clause tie-in) — deliberately, not randomly.

**The failure taxonomy here is representative; the failure rates are not.** No number below is a population estimate. A pool engineered to probe the refuse guard will over-represent refusals by construction. `category` metadata is structural only and never named an expected failure, so the labels reflect what the traces did, not what the pool "planted."

The denominator is kept: 9 correct traces (`modes: []`) are recorded as data, not discarded, so a later before/after comparison has a baseline.

## 3. Failure taxonomy with counts

Multi-label, so mode counts can exceed the failing-trace count.

| Mode                           | Count | Notes                                  |
| ------------------------------ | ----: | -------------------------------------- |
| `over-refused`                 |    22 | refused a question the corpus supports |
| `wrong-passage`                |     5 | top passages were the wrong section    |
| `incomplete-answer`            |     1 | answered but omitted/misstated part    |
| `should-have-refused`          |     0 | —                                      |
| `right-passage-wrong-citation` |     0 | —                                      |
| `hallucinated-subsection`      |     0 | —                                      |
| `other`                        |     0 | —                                      |
| **`[]` correct (denominator)** | **9** | all no-answer refusals                 |

- **Failing traces: 23 / 32.** Correct traces: **9 / 32** — every one a no-answer question the guard correctly refused.
- Refusal-reason breakdown of the 31 refusals (from `traces.ndjson`): `no_verified_claims` **26**, `model_refused` **5**.

## 4. Clusters

### Cluster A — Over-refusal via verbatim-verification drop (dominant, 22 traces; root cause owns ~17 of them outright)

> **⚠️ Root cause SUPERSEDED for `@cf/meta/llama-3.1-8b-instruct-fast` (2026-06-14).** The
> "verbatim-verification drop" mechanism below held for the deprecated `@cf/meta/llama-3.1-8b-instruct`
> model. A later instrumented probe on the `-fast` successor found the loss is at **generation, not
> verification**: `VERIFY_DROP=0`, with the model returning `{claims: []}` for 26/32 answerable
> questions. An isolating A/B spike pinned it to the `response_format: json_schema` grammar-constrained
> decoding collapsing the small model onto an empty claims array (`json_schema` 24/32 empty →
> `json_object` 0/32 empty). Fixed by switching to `json_object` + a two-shot exemplar — over-refusal
> 28→2. The original analysis is retained as the diagnosis-of-record for `-instruct`; see DECISIONS
> D5, [JOURNAL.md](../../JOURNAL.md), and the
> [slice spec](../../docs/superpowers/specs/2026-06-14-m3-over-refusal-generation-fix-design.md).

**Definition.** The corpus supports an answer and retrieval often surfaced the right passage, but the answer was suppressed and the trace refused — overwhelmingly with `no_verified_claims` (the Layer-3 guard in [`generate.ts`](../../src/retrieval/generate/generate.ts): each claim's `quote` must be a verbatim ≥12-char substring of a cited passage, or it is dropped; all dropped ⇒ refuse).

**Representative traces.**

- `q-ack-timeline` — target `10 CCR § 2695.5(e)(1)` retrieved at **rank 1, rerank 1.00**; refused `no_verified_claims`. The single most iconic demo question fails.
- `q-accept-deny` — the `2695.7(b)` family occupies ranks 1–3 at **1.00**; refused.
- `q-comms-vs-investigation` — the **only** complex-routed trace; the loop retrieved **both** targets (`2695.5(b)` 0.89, `2695.5(e)(3)` 0.58); still refused at verification.
- `q-reg-ack-20-days` — core HITL compliance question (SOP 20 days vs required 15); target retrieved at rank 1 (rerank 0.03); refused instead of answering "non-compliant."

**Root-cause hypothesis.** The bottleneck is **generation, not retrieval**. When the generator (`llama-3.1-8b-instruct-fast`) copies passage text verbatim, claims verify (see Cluster C); when it paraphrases, normalizes punctuation, or quotes <12 chars, every claim is dropped and the pipeline over-refuses. Retrieval put the controlling passage in front of the model in most of these traces — the verbatim-quote contract between the generator prompt and the deterministic guard is what's failing.

### Cluster B — Wrong-passage on multi-clause / abstract questions (5 traces)

**Definition.** The controlling section was absent from the top hits; the reranker surfaced adjacent-but-wrong sections, usually at low scores.

**Representative traces.**

- `q-penalties-tieback` — target `2695.12` (penalties) **never retrieved**; got `790.03(h)(15/16)` at ~0.04. The penalties section is under-represented/weakly matched.
- `q-denial-basis-reg-and-statute` — neither `2695.7(b)(1)` nor `790.03(h)(13)` in the top hits (got `2695.4(c)`, `2695.10(b)(2)`).
- `q-delay-documentation` — targets `2695.7(d)`+`790.03(h)(5)` absent; top hit `2695.7(e)` at 0.04.

**Root-cause hypothesis.** Retrieval quality is **bimodal**. Direct single-section lookups land the target at rank 1 (~1.0); conceptual, cross-section, and "Our SOP says X" register-clause framings match statute prose poorly (top rerank routinely <0.15). The dense+sparse hybrid is tuned for exact section-token matching (per D-decisions) and degrades on paraphrastic questions.

### Cluster C — Answered-but-wrong: unverified claim↔quote entailment (1 trace, high severity)

**Definition.** The one answered trace is substantively misleading.

- `q-full-timeline-overview` — states "**Acknowledgement of claim within 40 days**" (acknowledgement is **15 days**, `2695.5(e)(1)`) by attaching the claim to the accept/deny passage `2695.7(b)(2)`. `2695.5` (acknowledgement/investigation) was never retrieved — all hits were `2695.7(b)`/`2695.10`. The answer is also repetitive/garbled.

**Root-cause hypothesis.** The guard verifies that each `quote` is **present** in its cited passage, but not that the claim **text** is **entailed by** that quote. So a verbatim quote from the accept/deny section can carry a wrong "40-day acknowledgement" sentence past the guard. This is the exact `text↔quote` entailment gap [`generate.ts`](../../src/retrieval/generate/generate.ts) documents as out-of-scope and defers to the M3 faithfulness layer — error-analysis just produced its first concrete instance.

### Non-failure — the refuse guard (9 correct traces)

All 8 no-answer questions plus `q-reg-fraud-log` (no controlling citation in this corpus) correctly refused — including `q-federal-flood` (top rerank 0.52) and `q-medicare-coordination` (0.42), where the guard held despite non-trivial scores. This is the one component working as designed.

## 5. Tuning recommendations (against the D5-deferred knobs)

1. **Refuse-guard / generation contract — the #1 lever.** Cluster A is a generation↔verification mismatch, not a retrieval deficit. Actions, in order: (a) strengthen the generator prompt to **copy passage spans verbatim**; (b) consider normalized/fuzzy quote matching in `verifyClaims` (whitespace, `§`, smart quotes) before relaxing length; (c) add **claim-text↔quote entailment** scoring (Cluster C). Do **not** "fix" the over-refusal by weakening the guard alone — that would re-admit Cluster C errors.
   - **Update (2026-06-14, `-fast`):** the actual lever turned out to be neither the prompt nor `verifyClaims` (which dropped nothing — `VERIFY_DROP=0`) but the **`response_format` decoding mode**: `json_schema` was suppressing claims entirely. Switching to `json_object` (+ a two-shot exemplar to hold refusal recall) resolved the over-refusal; (a)/(b) proved unnecessary, and (c) the entailment scorer remains the right deferred follow-up. See DECISIONS D5.

2. **`relevanceFloor` — leave OFF / defer calibration (the spec's open risk, realized).** The supported vs. unsupported rerank distributions **do not separate cleanly**: an unsupported question scored 0.52 (`q-federal-flood`) while supported register-clause targets scored 0.03–0.54 (`q-reg-ack-20-days` 0.03, `q-reg-payment-30` 0.54). Any floor that catches the 0.52 false positive also kills correct-but-weakly-matched register questions. **Recommendation pending the golden set:** keep the floor undefined; revisit once a larger labeled set gives the distributions enough mass.

3. **Retrieve depth (`denseK`/`sparseK`/`finalK`/`contextTopN`).** Targets occasionally land at rank 8 (`q-doi-response`: `2695.5(e)(2)` at rank 8, 0.39, while general `2695.5(a)` won rank 1) — so the current `contextTopN`=8 is _barely_ sufficient and reranker precision on near-duplicate subsections is the real weakness. Tune `rerankTopN` and revisit `contextTopN` only after the generation fix; depth is not the binding constraint here.

4. **Loop caps (`maxIterations`/`contextCap`) and the complexity gate.** Only **1/32** routed complex, so this pool **cannot** calibrate loop caps — deferred. The prior finding: `classifyComplexity` keys on section tokens _in the query_, but the multi-section questions are natural-language (section numbers live in the expected answer). **Recommendation:** widen the gate's signal set to route multi-clause NL questions _before_ loop tuning is meaningful; flagged for the gate-tuning follow-up, value pending the golden set.

5. **Embedding/dimension bake-off (D11).** Out of reach for a 32-question pool — **recommendation pending the golden set**, as designed.

## 6. Handoffs

**Golden-set slice should encode:**

- The pool's `targetCitations` promoted to regulator-authored ground truth (DOI-sourced), especially the per-deadline values (acknowledgement **15**, accept/deny **40**, etc.) so the `q-full-timeline-overview` 40-day conflation is caught by an assertion, not luck.
- A dedicated no-answer set (the 9 correct traces are the seed) scored separately, per the refuse-guard discipline.

**Metrics/scorers the next slice should implement:**

- **Citation-span checker** — quote present in the cited passage (the existing guard, lifted into a scorer).
- **Claim-text↔quote entailment** — the missing layer Cluster C exposed.
- **Refusal-correctness** — over-refused vs. should-have-refused, scored against `category`.

**Candidate regression seeds (deduplicated — 23 failures collapse to ~5 seeds):**

1. `q-ack-timeline` — over-refusal despite rank-1 retrieval (represents ~17 Cluster-A traces).
2. `q-penalties-tieback` — wrong-passage on a multi-clause question (represents Cluster B).
3. `q-full-timeline-overview` — answered-but-wrong / unverified entailment (high value; Cluster C).
4. `q-reg-ack-20-days` — register-clause weak-retrieval over-refusal (HITL loop tie-in).
5. `q-ny-reg-64` — correct no-answer refusal (keep a passing case as a guard against regressions toward over-answering).

Per D5 policy: each selected seed is a **candidate** pending golden-set authoring; the cluster-level dedup is deliberate — 17 near-identical over-refusals become one seed, not seventeen.

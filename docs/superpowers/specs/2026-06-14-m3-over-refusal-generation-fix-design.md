# Close the over-refusal gap — generation decoding-mode fix — design

**Status:** design recorded, pre-implementation. Approved this session after two design-review
rounds. The root cause was **re-confirmed by fresh error-analysis** (the prior diagnosis was
falsified for the current model — see below), and the implementation strategy was **changed by a
diagnostic A/B spike** that isolated the single causal variable.
**Date:** 2026-06-14
**Roadmap slice:** M3 → the 🔴 "over-refusal" item — the binding constraint on the live demo.
([README roadmap](../../../README.md#roadmap) · [TECH_DEBT.md](../../../TECH_DEBT.md) top item).
**Relevant decisions:** D3/D11 (cheap-path = co-located Workers AI; the refuse-guard is a
centerpiece), D5 (error-analysis-first; the tuning knobs this slice was meant to calibrate). This
slice **supersedes the error-analysis report's Cluster-A root cause** for the `-fast` model and
will update DECISIONS D5 accordingly.

## Context & scope

The deployed copilot over-refuses. Retrieval is healthy (citation recall ≈ 0.89) and the refuse
guard is correct on the adversarial no-answer set (refusal recall 1.0), but **28 of 32 answerable
golden items refuse** — almost all with `no_verified_claims`. The gate aggregate pass rate sits at
≈ 30% against a 70% target.

**Scope: laser-focused on the generation empty-claims root cause.** Out of scope (logged as
separate follow-ups, not folded in): the complexity gate under-routing NL multi-clause questions,
and the Cluster-C text↔quote entailment scorer. The error-analysis below shows routing is **not**
the binding constraint here — the failures are cheap-path generation failures with the target
already retrieved.

## Error-analysis — re-confirming the failure mode (D5 discipline)

The committed error-analysis report ([evals/error-analysis/report.md](../../../evals/error-analysis/report.md))
attributes over-refusal to **Cluster A: "verbatim-verification drop"** — the generator paraphrases
or quotes < 12 chars, so `verifyClaims` drops every claim. **That analysis predates the forced swap
to `@cf/meta/llama-3.1-8b-instruct-fast`** (the original `-instruct` model was deprecated
2026-05-30). It was not trusted blindly.

A fresh instrumented probe over the 32 answerable golden questions on the **current `-fast` model**
(real Workers AI: `bge-m3` embed · `bge-reranker-base` rerank · `-fast` generate) recorded, per
question, where claims are lost — generation (`raw.claims=[]`) vs. verification (claims emitted,
all dropped):

| Outcome                                                     |  Count |
| ----------------------------------------------------------- | -----: |
| `GEN_EMPTY` — model returned `{refused:false, claims:[]}`   | **26** |
| `ANSWERED`                                                  |      5 |
| `GEN_REFUSED` — model set `refused:true`                    |      1 |
| `VERIFY_DROP` — claims emitted but all dropped by the guard |  **0** |

**The committed report's diagnosis is falsified for `-fast`.** `VERIFY_DROP = 0`: the guard drops
nothing because there is nothing to verify. The loss is at **generation**, not verification — even
when the controlling passage sits at **rank 1, rerank 1.00** (e.g. `g-ack-timeline` → target
`10 CCR § 2695.5(e)(1)` @ 1.00, yet `raw.claims=[]`). Consequence: the candidate "relax
`minQuoteChars` / fuzzy-match the quote" is a **no-op** — it would loosen a guard that is already
passing everything it sees. The 5 that answered are the list/enumeration questions; the model emits
claims for naturally-multi-item answers and goes empty on single-fact lookups.

## Diagnostic spike — isolating the causal variable (experimental foundation)

A second A/B spike held **prompt, retrieval, verification, and parsing constant** and varied only
the `response_format` decoding mode, over all 32 answerable questions:

```
A/B test — 32 answerable questions, identical unchanged prompt:

  response_format: json_schema   →  empty claims = 24 / 32   (parse failures: 0)
  response_format: json_object   →  empty claims =  0 / 32   (parse failures: 0)

Prompt, retrieval, verification, and parsing unchanged across both arms.
```

The spike **establishes `response_format` mode as the causal variable** — that much is proven, not
hypothesized: switching to `json_object` mode (valid-JSON guarantee, no rigid grammar) restores claim
emission to **0/32 empty** with **0 parse failures**, with everything else held constant. The **most
likely mechanism** is grammar-constrained decoding preferring the shortest schema-valid completion
(`{"refused":false,"claims":[]}` — `claims` is optional in the schema), but the spike does not prove
the model's internal behavior, and the implementation decision rests on the **observed causal effect**,
not on that mechanism being exactly right. The single model-refusal under both modes (`g-reg-comms-30`)
is a genuine decline, unchanged by the swap.

(The spike's `json_schema` empty count of 24 vs. the error-analysis probe's 26 is run-to-run
`temperature: 0.1` non-determinism across two separate real-model runs — not a discrepancy; both
show the dominant empty-generation failure, and the `json_object` arm is unambiguous at 0.)

Workers AI supports `response_format.type ∈ { "json_object", "json_schema" }` (confirmed against
current Cloudflare docs). `json_object` is the documented middle ground we now adopt.

**Therefore the first implementation phase changes only the decoding mode.**

## Design — Phase 1 (the proven core; minimal, single-variable)

All changes confined to `src/retrieval/generate/`.

1. **`json_schema` → `json_object`.** Both generation transports must change in lockstep:
   `workers-ai.ts` (REST adapter) and `binding.ts` (`env.AI` deployed path). Extract the shared
   request body — `response_format`, `max_tokens`, `temperature` — into **one exported constant**
   single-sourced by both adapters. This is **mandatory**, not incidental: if one transport keeps
   `json_schema` while the other moves, the eval pipeline and the live API silently diverge. The
   refactor removes the now-dead `RESPONSE_JSON_SCHEMA` and its `CLAIM_FIELDS` derivation.

2. **Everything else stays byte-for-byte unchanged** — and this is deliberate, to keep Phase 1 a
   clean single-variable change:
   - **`verify.ts` (the deterministic guard) — unchanged.** It is the faithfulness backstop and the
     no-answer protection. It now simply _has claims to verify_.
   - **`generate.ts` (the 3-layer refuse guard + drop-and-keep) — unchanged.**
   - **The prompt (`SYSTEM`, `buildMessages`) — unchanged.** The spike proved emission is restored
     _without_ prompt changes. Adding an eager "emit ≥1 claim" instruction now would be pure
     downside risk to refusal precision with no emission upside.
   - **`parseGeneration` — unchanged.** `json_object` produced 0 parse failures over 32 items;
     balanced-brace / fenced-prose recovery is **YAGNI-cut** (it was load-bearing only for a
     free-form path that this design abandons). If real parse failures ever appear, that is the
     motivation to add structural recovery — and it must stay a _parser_ (structural extraction
     only), never semantic repair (no inferring or fabricating claim content).

The experiment after Phase 1 is causally clean:

```
retrieval        = constant
verification     = constant
prompt           = constant
parsing          = constant
decoding mode    = changed   ← the only variable
```

## Design — Phase 2 (strictly conditional; may not run)

Run **only if** the Phase-1 gate measurement shows a real, named deficiency: weak
citation-accuracy / fact-faithfulness on the now-answered items, **or** a drop in refusal precision
on the no-answer set. If Phase 1 lands over-refusal low, faithfulness held, and refusal recall
intact, **Phase 2 does not run** — that is the correct, disciplined outcome.

If it runs, Phase 2 adds a **two-shot exemplar** (one answer + one refusal — a symmetric pair, so
the "emit a claim" signal is balanced by a "this is how you refuse" signal), measured as a separate
single change. Constraints, verified against the codebase:

- The exemplar trains the **real** claim shape `{ text, citation, quote }` — `citation` is a single
  string and **`quote` is load-bearing** (the guard locates it verbatim). Not a `citations: [...]`
  array.
- The exemplar's asserted facts must be **non-numeric and drawn from the 208 non-golden corpus
  provisions** (all 27 golden `requiredCitations` are off-limits — e.g. the misrepresentation
  prohibition `790.03(h)(1)` is `g-misrepresent-policy` and must not be used). Rationale: the verify
  guard already drops any _parroted_ exemplar quote (its text won't appear in the real retrieved
  passages), so the only residual contamination vector is exemplar _facts_ leaking into a claim's
  `text` — hence non-numeric.

## Testing (TDD)

Offline, no creds, pure functions — written first:

- The shared request-body constant uses `response_format: { type: 'json_object' }`, not
  `json_schema` (guards against silent regression / transport drift).
- `parseGeneration` still parses the existing tolerated shapes (wrapped `result.response`, bare
  `response`, object and JSON-string) — a characterization test, since we are _not_ changing it.
- (Phase 2 only) `buildMessages` contains both exemplars and the real `{text,citation,quote}` shape.

**Real-model behavior is proven by the eval gate, not by unit tests.** Mocking the LLM would only
re-assert our own assumptions; the spike already is the real-model evidence, and `eval:delta` is the
acceptance measurement.

## Verification & ratchet (`eval:delta` is the single source of truth)

`eval:delta` answers the right question — _what changed after the system changed_ (old capture vs.
new pipeline) — not `eval:score`'s _how good is the existing capture_. With real creds
(`.env.evals.local`):

1. `pnpm run eval:delta` → regenerates `outputs.ndjson` + `scorecard.json` + `delta.json` and
   **re-stamps `capture-meta.json`** (editing `src/retrieval/**` changes `pipelineHash`, so
   `capture-staleness.test.ts` fails until this runs).
2. `pnpm run eval:gate` (Promptfoo) replays the fresh capture and scores it.
3. **Ratchet** `EVAL_GATE_FLOOR` (a GitHub **repo variable**, `vars.EVAL_GATE_FLOOR`) to just below
   the new measured pass rate — a regression floor, never the target. Update the README's three
   numbers (`gateFloor` / `current` / `target`).
4. `pnpm check` green. Optional: `pnpm run deploy` + a live `POST /api/answer` spot-check returning
   a real cited card.

### Acceptance criteria (observable metrics, not mechanism)

- **Over-refusal:** answerable over-refusals reduced by **≥ 50%** (28 → ≤ 14); target much lower.
- **Refusal recall on the no-answer set:** **stays 1.0 (12/12)** — the hard invariant. With
  over-refusal no longer the main risk, the new main risk is its mirror image — hallucinated support
  on unanswerable questions — and refusal recall is the first metric that would expose it.
- **Fact-faithfulness:** **does not regress, and no new same-unit contradictions appear.** (Phrased
  as "no new contradiction failures" rather than a hard absolute, because the answered-item
  denominator grows sharply after Phase 1 and can wobble the ratio even under an objective
  improvement.)
- **Citation-span / citation-accuracy:** no regression greater than **2 percentage points** (the
  refresh-variance band) vs. the current scorecard — the one criterion made quantitative so it is as
  unambiguous as the others.
- **Gate aggregate pass rate strictly increases** (then the floor is ratcheted below it).

## Bookkeeping (part of done)

- Strike the 🔴 over-refusal item in [TECH_DEBT.md](../../../TECH_DEBT.md).
- Tick the M3 roadmap line in the README; update the three eval numbers.
- DECISIONS **D5**: record the json_schema-suppression finding and that it superseded the report's
  Cluster-A root cause for the `-fast` model.
- Correct the superseded Cluster-A root cause in
  [evals/error-analysis/report.md](../../../evals/error-analysis/report.md) (note the model-version
  boundary; the original analysis remains valid for the deprecated `-instruct` model).
- [JOURNAL.md](../../../JOURNAL.md): the falsified-diagnosis dead end — "the report blamed the guard;
  the A/B spike proved it was grammar-constrained decoding" — is a strong diagnosis-first story.

## Risks

- **`json_object` quality is unmeasured.** The spike proved _emission_, not _correctness_ of the
  emitted claims. Phase 1's `eval:delta` is exactly the measurement; the acceptance criteria gate it.
- **Refusal-precision erosion.** Restoring emission could let the model assert weakly-supported
  claims on no-answer questions. Mitigated by the unchanged verify guard and gated by the refusal-recall
  invariant.
- **Phase-2 contamination** (only if Phase 2 runs). Mitigated by the non-numeric, non-golden exemplar
  - the guard dropping parroted quotes + the fact-faithfulness gate.

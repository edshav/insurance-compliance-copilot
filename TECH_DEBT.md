# Tech Debt

A living list of **known shortcuts, gaps, and deferred fixes** in this codebase — things the
current code does in a known-suboptimal way that we'd improve given time. Add an item when you
take a shortcut; strike it when it's fixed.

Distinct from its two sibling docs — don't duplicate their content here:

- **[DECISIONS.md](DECISIONS.md)** — _what was chosen_, including **deliberately deferred scope**
  (online eval tier, guardrail spans, context/memory management, semantic caching, A2A). That
  deferred work is additive-by-design — **not** debt. Don't relist it here.
- **[JOURNAL.md](JOURNAL.md)** — _what broke and what it taught_ (diagnosis-first log of issues
  already hit).

Severity: 🔴 correctness/UX-blocking · 🟡 resilience/maintainability · 🟢 polish.

---

## ~~🔴 Over-refusal — the generator returned zero claims~~ ✅ FIXED 2026-06-14

`response_format` `json_schema`→`json_object` (the grammar mode was collapsing the small model onto
an empty claims array — **not** a guard bug). Over-refusal 28→2, gate floor 25%→50%. Full writeup in
[JOURNAL.md](JOURNAL.md) + DECISIONS D5 (not duplicated here); the residual is tracked next.

## 🟡 Cluster-C text↔quote entailment gap (residual after the over-refusal fix)

- **Where:** `src/retrieval/generate/verify.ts` (the guard) + `src/evals/` (no scorer for it yet).
- **What:** the refuse guard proves a `quote` is **verbatim-present** in a cited passage, but not
  that it **entails** the claim's `text`. After the over-refusal fix two residuals remain on the
  golden set: one no-answer question (`na-fraud-log`) is answered from a tangential-but-verbatim
  passage (refusal recall 0.92, not 1.0), and one answer (`g-reg-comms-30`) is correct but
  repetitive/self-contradictory. A `repetition_penalty` trial was rejected — it pushed the model
  off the verbatim quotes the guard needs, dropping citation-span validity.
- **Fix:** the deferred claim-text↔quote entailment scorer (DECISIONS D5 handoff); possibly a
  second-pass entailment check. Out of scope for the over-refusal slice by design.
- **Status:** Open — deliberately deferred; the proper fix is the entailment layer, not prompt
  overfitting to one golden item.

## 🟢 Workbench complex-path example must avoid comparison framing (Cluster-C fallout)

- **Where:** `src/components/workbench/question-form.tsx` (the `SAMPLES` chips); manifests on the
  live workbench landing page.
- **What:** the second seeded example exists to trip the complex route so the route badge demos
  both paths — but comparison-framed multi-clause questions over-refuse (the Cluster-C entailment
  gap above). The original chip ("Compare the acknowledgement deadline in 2695.5 with the decision
  deadline in 2695.7") routed complex yet landed on a refusal, a poor first impression on the demo
  URL. Reseeded with an additive multi-section question ("What deadlines do sections 2695.5 and
  2695.7 set…") that routes complex **and** answers — a workaround, not a fix.
- **Fix:** the same claim-text↔quote entailment scorer that resolves Cluster-C; once comparison
  questions answer reliably, a comparison-framed chip can return.
- **Status:** Worked around — the chip now answers; the underlying comparison over-refusal is the
  deferred entailment work.

## 🟡 `createPool` lacks `query_timeout`

- **Where:** `src/retrieval/store/client.ts`.
- **What:** the M4 hardening added `connectionTimeoutMillis` + `statement_timeout`, but neither
  bounds a Hyperdrive→origin stall: the local connect succeeds and the statement never reaches the
  server, so a stuck origin connection hangs past both. Only node-pg's client-side `query_timeout`
  bounds it. (This is exactly the gap that let the IPv6 origin issue hang ~70s instead of returning
  a fast 503 — see [JOURNAL.md](JOURNAL.md).)
- **Fix:** add `query_timeout` to the Pool config so a stuck query surfaces as a classified 503.
- **Status:** Open — recommended defense-in-depth.

## 🟡 Per-request pool + concurrent multi-query answer path

- **Where:** `src/server/answer.ts`, `src/retrieval/store/client.ts`.
- **What:** `runAnswer` creates a fresh `pg.Pool` per request and fires `loadRegister` + dense +
  sparse concurrently on it. Under connection pressure or a slow origin this contends and amplifies
  hangs, and it pays pool setup per request. Single-query routes (`/api/retrieve`) are unaffected.
- **Fix:** consider connection reuse, bounded concurrency, or leaning on Hyperdrive's pooling
  deliberately. Measure before changing.
- **Status:** Open — low urgency now that the origin is IPv4-healthy.

## 🟢 `as never` cast in `queryWithRetry`

- **Where:** `src/retrieval/store/client.ts`.
- **What:** `pool.query<R>(text, params as never)` works around pg's overload topology with a
  stronger cast than necessary; `as unknown[]` may satisfy it.
- **Fix:** verify the lighter cast typechecks and swap.
- **Status:** Open — cosmetic.

## 🟢 Error classification by message-substring

- **Where:** `src/server/errors.ts` (`classifyApiError`); a connection-timeout regex is duplicated
  in `src/retrieval/store/client.ts` (`isConnectionTimeout`).
- **What:** errors are classified by matching library/platform message text (`"is not seeded"`,
  `"timeout exceeded when trying to connect"`). Stable today, but fragile if pg/Hyperdrive change
  wording. The regex duplication across the `#/retrieval`↔`#/server` boundary is an intentional copy
  (the import-boundary rule forbids sharing), so it has two edit sites.
- **Fix:** typed domain errors thrown at the source would beat message-sniffing.
- **Status:** Open — acceptable; revisit if it ever misclassifies.

## 🟢 Eval-quality stubs (known, partly by-design)

- **Where:** `src/evals/`, `evals/golden/`.
- **What:** `FakeJudge` stands in for the real Gemini semantic-faithfulness grader (Gemini
  deferred); the golden set is agent-curated with the human fidelity audit pending
  (`humanAudited: false`); only an aggregate eval floor exists (no per-metric hard floors).
- **Fix:** wire the real judge when Gemini lands; run the human audit; add per-metric floors.
- **Status:** Open — overlaps planned D5/eval work; tracked here so it isn't lost.

## 🟢 promptfoo-action forced onto Node 24 via env var

- **Where:** `.github/workflows/ci.yml` (`evals` job, "Promptfoo gate" step).
- **What:** `promptfoo/promptfoo-action`'s latest release (v1.3.3) still declares
  `runs.using: node20`, and the pinned SHA is already its default-branch HEAD — there's no newer
  version to pin. To clear GitHub's Node 20 deprecation warning the step sets
  `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24: true`, forcing the bundled JS onto Node 24. This is a
  workaround, not an upstream fix; if the bundle ever hits a Node 24 incompatibility the step
  breaks (GitHub removes Node 20 from runners 2026-09-16 regardless).
- **Fix:** when upstream ships a Node 24 build, bump the SHA + `# vX.Y.Z` comment (Dependabot will
  surface it) and drop the `FORCE_JAVASCRIPT_ACTIONS_TO_NODE24` env block. Tracked upstream:
  [promptfoo/promptfoo-action#956](https://github.com/promptfoo/promptfoo-action/issues/956).
- **Status:** Open — low urgency; warning is silenced, behavior unchanged.

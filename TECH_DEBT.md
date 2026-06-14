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

## 🔴 Over-refusal — the generator returns zero claims

- **Where:** `src/retrieval/generate/` (prompt, `response_format` schema, model choice).
- **What:** on the cheap path, `@cf/meta/llama-3.1-8b-instruct-fast` returns `{ claims: [] }` for
  answerable questions, so every answer becomes a `no_verified_claims` refusal (a valid 200, but
  no cited answer). Retrieval is healthy (recall ≈ 0.89) — the model just doesn't emit verifiable
  claims. Per the README metrics, **28 of 32 answerable items over-refuse** (`current` ≈ 30%,
  `target` 70%). This is the binding constraint on the live demo.
- **Fix:** prompt tuning / a more capable generator / relax the verbatim-quote requirement, then
  re-run the eval gate. The M3 D5 error-analysis already calibrated these knobs.
- **Status:** Open — the designated next slice.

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

# Live Cloudflare Workers deploy + AI Gateway routing — design

**Status:** design recorded, pre-implementation. Three scoping forks were resolved with the
user this session (1. AI Gateway **routes the Workers AI binding** now, not just provisioned
for the deferred Gemini path · 2. the production Supabase DB is **fully current** — slice is
deploy + verify, not DB provisioning · 3. **Claude drives** the ops from the authed wrangler
shell, except gateway creation, which the user does in the dashboard).
**Date:** 2026-06-14
**Roadmap slice:** M4 → "Live Cloudflare Workers URL (+ AI Gateway)"
([README roadmap](../../../README.md#roadmap)) — the first unchecked M4 line.
**Relevant decisions:** D10 (Cloudflare Workers as the single deploy target; AI Gateway named
as a platform-provided front for Gemini), D11 (two-provider topology — Gemini full loop _via
AI Gateway_ + co-located Workers AI cheap path via `env.AI`; **Gemini deferred**), D27 (the
observability layer whose `Traced*` decorators compose with the new gateway decorator on the
same `AiRunner` seam). **This slice records a new D29** refining D10/D11's "AI Gateway in
front of Gemini" framing to the reality that ships: AI Gateway fronts the **Workers AI
binding** now; Gemini routing is preserved as the deferred target.

## Context & scope

M1–M3 are complete. This is the first M4 slice: a **live, verifiable Cloudflare Workers URL**
with AI Gateway in front of the model calls.

**The reframe that defines this slice.** D10/D11 frame AI Gateway as sitting _in front of
Gemini_ — caching/analytics/retries for the full agentic loop. But **Gemini is deferred**:
the entire live pipeline (embed · rerank · generate · loop reasoning · diff proposal) runs on
the co-located **Workers AI binding** (`env.AI`) via `BindingEmbedder` / `BindingReranker` /
`BindingGenerator` / `BindingLoopReasoner` / `BindingDiffProposer`. So "wire AI Gateway"
cannot mean "route Gemini" yet. The honest, working interpretation — chosen by the user — is
to **route the Workers AI binding calls through an AI Gateway**, which Cloudflare supports via
a third options arg to `env.AI.run()`. This buys real request caching, usage/cost analytics,
logging, and retries over the calls the deploy actually makes.

**Current state established this session:**

- `pnpm run deploy` (`vite build && wrangler deploy`) is the existing deploy path; the project
  has deployed green before (D17/D18).
- wrangler is OAuth-authed in the working shell (`edshav@protonmail.com`, account
  `701f35013fe1ce7a57f3eabdaa48d1bc`). The token has `workers (write)` etc. but **no AI
  Gateway scope** — so gateway _creation_ is a user/dashboard step; deploy + verify are not.
- The production Supabase DB behind the `HYPERDRIVE` config (`5034d706…` in `wrangler.jsonc`)
  is **fully current**: all 5 migrations applied, corpus indexed with real `bge-m3`, register
  seeded. No DB provisioning in this slice.

**Verified mechanics (current Cloudflare docs, fetched this session):**

- **Binding routing:** `env.AI.run(model, inputs, { gateway: { id, skipCache?, metadata? } })`
  — the gateway config is an optional **third** argument.
- **Creation:** there is **no `wrangler ai-gateway` command** (wrangler 4.98.0 exposes only
  `ai models` / `ai finetune`). Gateways are created in the dashboard or via
  `POST /accounts/{id}/ai-gateway/gateways`.
- **Auth mode:** the gateway must be created **without** "Authenticated Gateway" enabled — the
  Workers AI binding cannot set the `cf-aig-authorization` header an authenticated gateway
  requires.

**Decisions locked with the user this session (the three forks):**

1. **AI Gateway meaning →** route the Workers AI binding through a real gateway now (Option A
   below), no-op when unconfigured. Not "provision-and-document-only."
2. **Prod DB →** fully current; deploy + verify only.
3. **Execution →** Claude drives create-config / deploy / verify from the authed shell;
   **user creates the gateway** in the dashboard (slug `icc`, Authenticated Gateway off).

**Out of scope (YAGNI / deferred, all additive without rewrite):** routing **Gemini** through
the gateway (Gemini itself is deferred); per-call `skipCache` / `cacheTtl` / `metadata` tuning
(the decorator leaves room but ships with `{ gateway: { id } }` only); the Langfuse live-trace
smoke (its own already-documented deploy-time step — mentioned, not folded in); a CI/CD deploy
job (deploy stays the manual `pnpm run deploy`); custom domain / routes (the
`*.workers.dev` URL is the deliverable).

## Architecture — one decorator on the `AiRunner` seam

The `AiRunner` seam (`src/retrieval/ai-binding.ts`) is the single structural view of `env.AI`
that every binding adapter calls through. AI Gateway routing is added as **one decorator** on
that seam, applied once where adapters are built — symmetric with how `Traced*` already
decorates the same call path, and orthogonal to it.

```
cfg.ai (env.AI)
   │  withGateway(cfg.ai, gatewayId)      ← new: injects { gateway: { id } } into .run()
   ▼
BindingEmbedder / BindingReranker / BindingGenerator / BindingLoopReasoner / BindingDiffProposer
   │  (unchanged — still call this.ai.run(model, inputs))
   ▼
TracedEmbedder / TracedReranker / …       ← unchanged: spans fire exactly as before
```

The gateway decorator wraps `cfg.ai` **before** the `Binding*` adapters construct, which are
in turn wrapped by `Traced*`. So the span hierarchy (`embed_query` / `generate` / `rerank` /
`plan` / `assess` / `propose_diff`) is untouched, and gateway routing is invisible to both the
adapters and the tracing layer. Two orthogonal decorators composed on one seam.

**No-op when unconfigured.** When `AI_GATEWAY_ID` is empty (local dev, the offline eval gate,
any unconfigured env), `withGateway` is not applied and `.run()` calls hit the binding
directly — the current behavior. This matches the Langfuse exporter and the rate limiter:
every hardening seam degrades to a no-op when its config/binding is absent. The `fake` branch
(Fake\* adapters, no `cfg.ai`) never touches the gateway at all.

## File-level changes

### 1. `src/retrieval/ai-binding.ts` — widen the seam + add the decorator

- Add `AiGatewayOptions = { id: string }` — **deliberately minimal**, mirroring the file's
  existing "minimal structural view, NOT the generated `Ai` type" philosophy for `AiRunner`.
  `skipCache` / `cacheTtl` / `metadata` are **not** declared up front (scope defers their
  tuning); widening this later is a one-line change. (Review point 2.)
- Widen `AiRunner.run` to accept an optional third arg:
  `run(model: string, inputs: Record<string, unknown>, options?: { gateway?: AiGatewayOptions }): Promise<unknown>`.
  (The real `env.AI.run` already accepts it; widening the structural seam keeps the cast in
  the route valid and lets the decorator pass options through.)
- Add `withGateway(ai: AiRunner, gatewayId: string): AiRunner` that **merges** rather than
  overwrites, so the decorator stays composable if a caller ever supplies its own options:
  ```ts
  run: (model, inputs, options) =>
    ai.run(model, inputs, {
      ...options,
      gateway: { ...options?.gateway, id: gatewayId },
    })
  ```
  The forced `id` is applied last, so the decorator's job (pin the gateway id) is preserved
  while any caller-supplied top-level options and `gateway` sub-fields survive. Adapters pass
  no options today; the merge guards against future call sites silently losing them. (Review
  point 1 — the load-bearing fix.)

### 2. `src/server/env.ts` — read the gateway id into `ServiceEnv`

- Add `gatewayId?: string` to `ServiceEnv`, read from `env.AI_GATEWAY_ID`, normalizing empty
  string → `undefined` (same treatment as the `fake` flag derives from `FAKE_AI`).

### 3. `src/server/adapters.ts` — apply the decorator once

- In the **non-fake** branch of `buildPipelineAdapters` (the four pipeline adapters —
  `BindingEmbedder` / `BindingReranker` / `BindingGenerator` / `BindingLoopReasoner`) **and**
  in `buildProposer` (the fifth, `BindingDiffProposer`), compute
  `const ai = cfg.gatewayId ? withGateway(cfg.ai, cfg.gatewayId) : cfg.ai` and pass `ai` into
  the `Binding*` constructors. Fake branch unchanged. `Traced*` wrapping unchanged.

### 4. `wrangler.jsonc` — declare the var

- Add `"AI_GATEWAY_ID": ""` to `vars` with a comment: empty → direct binding calls; the
  deployed value is the gateway slug (an account-scoped label, **not a secret**, like the
  Hyperdrive config `id`). After the user creates the gateway, set it to `"icc"`.
- Run `pnpm run cf-types` so `env.AI_GATEWAY_ID` is typed on the generated `Env`.

### 5. Tests (TDD — written first)

- `src/retrieval/ai-binding.test.ts` (new): `withGateway` injects `{ gateway: { id } }` as the
  third arg of the wrapped runner's `.run()` (assert via a spy `AiRunner`), passes
  `model` / `inputs` through unchanged, and **merges** a caller-supplied options object instead
  of dropping it (caller fields survive; the forced `id` wins). Plus an error-propagation case:
  a rejected inner `.run()` **rejects through** the wrapper — no swallowing (guards against a
  future refactor wrapping it in try/catch). (Review point 5.)
- Extend `src/server` adapter coverage: `buildPipelineAdapters` / `buildProposer` route
  through the gateway when `cfg.gatewayId` is set and call the binding directly when it is not.
  Assert at the seam (spy runner records whether the third arg was present), not via network.

## Ops sequence (Claude drives, except step 1)

1. **User (dashboard):** AI → AI Gateway → _Create Gateway_, slug **`icc`**, "Authenticated
   Gateway" **off**. (Alternative: provide a token with AI Gateway Edit and Claude `curl`s the
   create endpoint.)
2. **Claude:** set `AI_GATEWAY_ID: "icc"` in `wrangler.jsonc`; `pnpm run cf-types`.
3. **Claude:** `pnpm check` (canonical gate — typecheck + lint + format + test). Must be green.
4. **Claude:** `pnpm run deploy`.
5. **Claude:** verify live — `POST <worker-url>/api/answer` with a real claims-handling
   question → expect HTTP 200 + a cited answer (real Workers AI, **billable**, against the
   current prod Supabase via Hyperdrive). Confirm the request appears in the AI Gateway
   dashboard (logs/analytics), which proves routing end-to-end.
6. **User (optional, separate):** the Langfuse live-trace smoke
   (`wrangler secret put LANGFUSE_PUBLIC_KEY` / `…SECRET_KEY` → redeploy → confirm the
   `invoke_agent` trace lands) — out of this slice unless requested.

## Docs

- **README** — check `[x] Live Cloudflare Workers URL (+ AI Gateway)` in the roadmap; add the
  live URL to the status line and the local-development/deploy notes.
- **DECISIONS.md** — new **D29**: live deploy landed; AI Gateway fronts the **Workers AI
  binding** now (refining D10/D11's "in front of Gemini" framing, since Gemini is deferred);
  the decorator-on-the-seam shape; no-op when `AI_GATEWAY_ID` empty; Gemini routing preserved
  as the deferred target.
- **docs/observability.md** — add `AI_GATEWAY_ID` to the environment-configuration table and a
  short "AI Gateway routing" note (creation, the Authenticated-Gateway-off requirement, the
  decorator, no-op-when-empty).

## Risks & mitigations

- **Gateway must pre-exist.** The Workers AI binding does not auto-create the gateway; a bad
  slug surfaces as a runtime error on the first real call. Mitigation: verify step 5 hits a
  200 and the dashboard shows the request before declaring done; the slug lives in one var.
- **Authenticated Gateway misconfig.** If the user enables auth on the gateway, binding calls
  fail (no `cf-aig-authorization`). Mitigation: the spec and the create step call out "off."
- **Billable verification.** Step 5 makes a real Workers AI call. Acceptable and intended — a
  live URL that has never served a real answer is not "verified." One query suffices.
- **`pnpm dev` first-request OTel re-optimization** (known issue, docs/observability.md) is
  unrelated to this slice and unaffected — production builds are unaffected.

## Success criteria

- A `*.workers.dev` URL serves `POST /api/answer` with a 200 cited answer against prod data.
- That request is visible in the AI Gateway dashboard (routing proven).
- `AI_GATEWAY_ID` empty ⇒ direct binding calls (no-op), verified by **unit test** (see the
  point-3 resolution below for why this is not separately re-deployed to prod).
- `pnpm check` green; README box checked; D29 + observability docs updated.

## Review feedback folded in (2026-06-14)

External design review (8.5/10). Resolution of its five points:

1. **Merge options, don't overwrite (accepted — the load-bearing fix).** `withGateway` now
   merges (`{ ...options, gateway: { ...options?.gateway, id } }`) so the decorator stays
   composable. Folded into file-change 1 + the test plan.
2. **Don't pre-widen the seam type (accepted).** `AiGatewayOptions` ships as `{ id: string }`
   only — consistent with the file's existing minimal-structural-seam philosophy. Folded in.
3. **Verify both gateway modes 200 on prod (intent honored, prescription declined).** The
   gateway-**disabled** path is the _long-running production path_ — every prior deploy ran
   direct binding calls — and this slice **leaves its underlying `env.AI.run(model, inputs)`
   behavior unchanged**; the enabled path adds the decorator + gateway hop _on top of_ the same
   pipeline (a different composition branch, not literally a code subset — a follow-up review
   sharpened this wording). It is also unit-tested. So a second prod deploy with
   `AI_GATEWAY_ID=""` + an extra billable call is low-value ceremony — **not** a required
   criterion; available on request as belt-and-suspenders.
4. **D10 amendment vs new D29 (declined — house convention).** The living-log convention is a
   new numbered decision that references the prior (D28 _refines_ D17; D16/D17/D22 _supersede_
   D9/D15/D21), never an in-place amendment — that would erase the planned-vs-shipped delta the
   log preserves. Keeping **D29 "(refines D10/D11)"**. (Reviewer flagged this non-critical.)
5. **Error-propagation test (accepted).** Added `withGateway` rejects-through-the-wrapper case
   to the test plan (file-change 5).

# Over-refusal generation-fix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the cheap-path generator emit verifiable claims for answerable questions by switching Workers AI `response_format` from `json_schema` to `json_object`, holding refusal precision, proven on the eval gate.

**Architecture:** Single-variable change confined to `src/retrieval/generate/`. The rigid `json_schema` grammar-constrained decoding collapses `@cf/meta/llama-3.1-8b-instruct-fast` onto an empty `claims` array (proven by an A/B spike: 24/32 → 0/32 empty when switched to `json_object`, prompt/retrieval/verify constant). Both generation transports (REST `workers-ai.ts` + `env.AI` `binding.ts`) are moved in lockstep via one shared request-body constant. The deterministic verify guard, the refuse guard, the prompt, and the parser are all left **byte-for-byte unchanged**, so the experiment is causally clean and faithfulness is preserved.

**Tech Stack:** TypeScript · Cloudflare Workers AI (`response_format: json_object`) · Vitest · pgvector (local `icc-hitl-pg`) · Promptfoo eval gate · `eval:delta` (real Cloudflare creds in `.env.evals.local`).

**Full design:** [docs/superpowers/specs/2026-06-14-m3-over-refusal-generation-fix-design.md](../specs/2026-06-14-m3-over-refusal-generation-fix-design.md)

**Scope guard — do NOT touch:** the loop reasoner (`src/retrieval/loop/reasoner/*`) keeps its own `json_schema` — it is a different model call (query planning, not answer generation) and is out of scope. Do not change the prompt (`SYSTEM`/`buildMessages`), `verify.ts`, `generate.ts`, or `parseGeneration` in Phase 1.

**Pre-change baseline (from the current committed `evals/golden/scorecard.json`) — compare against these in Task 2:**

- `counts.overRefused` = **28** (of 32 answerable) → must drop ≥50% (≤ **14**)
- `refusal.recall` = **1.0** (12/12 no-answer items refuse) → must **stay 1.0** (hard invariant)
- `generation.factFaithfulness` = **1.0** → must not regress / no new same-unit contradictions
- `generation.citationValidity` = **0.60**, `generation.citationAccuracy` = **0.71** → no regression > 2 pp
- Gate aggregate pass ≈ **30%** (13/44) → must strictly increase

---

## Task 1: Swap `json_schema` → `json_object` via a shared request-body constant

Both generator transports change together (the spec's lockstep requirement). One commit.

**Files:**

- Modify: `src/retrieval/generate/workers-ai.ts` (add `GENERATION_REQUEST_OPTS`; use it in `call()`; remove dead `RESPONSE_JSON_SCHEMA` + `CLAIM_FIELDS`)
- Modify: `src/retrieval/generate/binding.ts` (import + use `GENERATION_REQUEST_OPTS`; drop the `RESPONSE_JSON_SCHEMA` import)
- Test: `src/retrieval/generate/workers-ai.test.ts` (assert `json_object`)
- Test: `src/retrieval/generate/binding.test.ts` (assert `json_object`)

- [ ] **Step 1: Update the REST-adapter test to expect `json_object`**

In `src/retrieval/generate/workers-ai.test.ts`, replace the test body at lines 85–105. Change the title and the assertion, and add assertions that the shared opts are wired and the grammar schema is gone:

```ts
it('POSTs messages + json_object response_format and returns parsed claims', async () => {
  const fetchMock = vi.fn(async () =>
    mockOnce({ result: { response: okClaims } }),
  )
  vi.stubGlobal('fetch', fetchMock)
  const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
  const out = await g.generate(ctx)
  expect(out).toEqual(okClaims)
  const [url, init] = fetchMock.mock.calls[0] as unknown as [
    string,
    { headers: Record<string, string>; body: string },
  ]
  expect(url).toBe(
    'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/meta/llama-3.1-8b-instruct-fast',
  )
  expect(init.headers.Authorization).toBe('Bearer tok')
  const body = JSON.parse(init.body)
  expect(body.response_format.type).toBe('json_object')
  expect(body.response_format.json_schema).toBeUndefined()
  expect(body.max_tokens).toBe(2048)
  expect(body.temperature).toBe(0.1)
  expect(Array.isArray(body.messages)).toBe(true)
  expect(JSON.stringify(body.messages)).toContain('10 CCR § 2695.5(e)(1)')
})
```

- [ ] **Step 2: Update the binding-adapter test to expect `json_object`**

In `src/retrieval/generate/binding.test.ts`, change the test title (line 33) and the `response_format` in the `toMatchObject` (line 44):

```ts
  it('parses a structured bare response and sends the json_object format', async () => {
```

```ts
expect(inputs).toMatchObject({
  response_format: { type: 'json_object' },
  max_tokens: 2048,
  temperature: 0.1,
})
```

- [ ] **Step 3: Run both tests to verify they FAIL**

Run: `pnpm exec vitest run src/retrieval/generate/workers-ai.test.ts src/retrieval/generate/binding.test.ts`
Expected: FAIL — both assert `json_object` but the implementation still sends `json_schema`.

- [ ] **Step 4: Add the shared request-body constant and remove the dead schema (`workers-ai.ts`)**

In `src/retrieval/generate/workers-ai.ts`, delete the `CLAIM_FIELDS` const + its doc comment (lines 27–30) and the entire `RESPONSE_JSON_SCHEMA` block + its doc comment (lines 32–53). Replace them with:

```ts
/** The non-message request fields, single-sourced so the REST adapter and the
 *  env.AI binding adapter cannot drift. `json_object` mode (NOT `json_schema`):
 *  the rigid grammar constraint collapsed @cf/meta/llama-3.1-8b-instruct-fast
 *  onto an empty claims array for answerable questions — a D5 A/B spike measured
 *  24/32 → 0/32 empty when switched, prompt/retrieval/verify held constant.
 *  json_object keeps a valid-JSON guarantee without the grammar.
 *
 *  max_tokens headroom: a truncated JSON object fails the parse, the single
 *  repair retry truncates again, and generateAnswer throws instead of answering.
 *  D5 can tune this against measured answer lengths. */
export const GENERATION_REQUEST_OPTS = {
  response_format: { type: 'json_object' as const },
  max_tokens: 2048,
  temperature: 0.1,
} as const
```

Keep `ClaimSchema` and `RawSchema` (the parse-side contract) untouched.

- [ ] **Step 5: Use the shared constant in the REST `call()` (`workers-ai.ts`)**

Replace the `body:` block inside `call()` (currently lines ~153–165) with:

```ts
      body: JSON.stringify({ messages, ...GENERATION_REQUEST_OPTS }),
```

- [ ] **Step 6: Use the shared constant in the binding adapter (`binding.ts`)**

In `src/retrieval/generate/binding.ts`, change the import block (lines 4–10) to drop `RESPONSE_JSON_SCHEMA` and add `GENERATION_REQUEST_OPTS`:

```ts
import {
  buildMessages,
  GENERATION_REQUEST_OPTS,
  parseGeneration,
  REPAIR_NOTE,
} from './workers-ai'
import type { WorkersAiGenResponse } from './workers-ai'
```

Replace the `this.ai.run(...)` inputs (currently lines 32–40) with:

```ts
const out = (await this.ai.run(this.id, {
  messages,
  ...GENERATION_REQUEST_OPTS,
})) as WorkersAiGenResponse
```

- [ ] **Step 7: Run the generate tests + typecheck to verify GREEN**

Run: `pnpm exec vitest run src/retrieval/generate && pnpm run typecheck`
Expected: PASS — all generate unit tests pass; `tsc --noEmit` reports no errors (confirms no dangling `RESPONSE_JSON_SCHEMA` reference).

> NOTE: do **not** run full `pnpm check` yet — `capture-staleness.test.ts` will fail because editing `src/retrieval/**` changed `pipelineHash`. That is expected and is resolved in Task 2.

- [ ] **Step 8: Commit**

```bash
git add src/retrieval/generate/workers-ai.ts src/retrieval/generate/binding.ts \
        src/retrieval/generate/workers-ai.test.ts src/retrieval/generate/binding.test.ts
git commit -m "fix(generate): json_schema -> json_object to stop empty-claims over-refusal

The rigid json_schema grammar-constrained decoding collapsed
@cf/meta/llama-3.1-8b-instruct-fast onto an empty claims array for answerable
questions (D5 A/B spike: 24/32 -> 0/32 empty when switched, prompt/retrieval/
verify held constant). Single-source the non-message request body so the REST
and env.AI transports cannot drift; remove the now-dead RESPONSE_JSON_SCHEMA.
Verify guard, refuse guard, prompt, and parseGeneration unchanged.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 2: Refresh the eval capture & measure against acceptance criteria

Regenerate the frozen capture through the new pipeline (real Cloudflare creds) and check the acceptance criteria. This is the **source of truth** for whether Phase 1 worked.

**Files:**

- Modify (generated): `evals/golden/outputs.ndjson`, `evals/golden/outputs.naive.ndjson`, `evals/golden/scorecard.json`, `evals/golden/scorecard.naive.json`, `evals/golden/delta.json`, `evals/golden/capture-meta.json`

- [ ] **Step 1: Confirm the local index is ready (real bge-m3 embeddings + register)**

Run:

```bash
PGPASSWORD=postgres psql -h 127.0.0.1 -p 5544 -U postgres -d postgres -t -c \
  "select embedder, count(*) from embeddings where embedder='@cf/baai/bge-m3' group by embedder;"
```

Expected: `@cf/baai/bge-m3 | 227`. If empty, the container/index isn't ready — run `pnpm run db:setup` first.

- [ ] **Step 2: Run the eval refresh through the new pipeline (real creds)**

Run:

```bash
set -a; . ./.env.evals.local; set +a
pnpm run eval:delta
```

Expected: prints a `delta (full−naive): …` line and rewrites the six `evals/golden/*` artifacts above, including a re-stamped `capture-meta.json` (new `pipelineHash`). Takes a few minutes (real Workers AI, ~88 calls).

- [ ] **Step 3: Check the acceptance criteria against the new scorecard**

Run:

```bash
node -e "const c=require('./evals/golden/scorecard.json'); console.log(JSON.stringify({counts:c.counts, refusal:c.refusal, generation:c.generation}, null, 2))"
```

Acceptance (compare to the Pre-change baseline at the top of this plan):

- `counts.overRefused` ≤ **14** (≥50% reduction from 28)
- `refusal.recall` == **1.0** (HARD — must not regress)
- `generation.factFaithfulness` ≥ baseline (1.0) OR no new same-unit contradiction failures
- `generation.citationValidity` ≥ 0.60 − 0.02 and `generation.citationAccuracy` ≥ 0.71 − 0.02

**Decision point:**

- **All criteria met** → skip Task 5 (Phase 2). Proceed to Task 3.
- **`refusal.recall` < 1.0, or over-refusal not reduced ≥50%, or citation/fact regression** → do Task 5 (Phase 2 two-shot) before Task 3, then re-run this task.

- [ ] **Step 4: Verify the staleness gate now passes**

Run: `pnpm exec vitest run src/evals/capture-staleness.test.ts`
Expected: PASS (the re-stamped `pipelineHash` matches the working tree).

- [ ] **Step 5: Commit the refreshed capture**

```bash
git add evals/golden/outputs.ndjson evals/golden/outputs.naive.ndjson \
        evals/golden/scorecard.json evals/golden/scorecard.naive.json \
        evals/golden/delta.json evals/golden/capture-meta.json
git commit -m "test(evals): refresh golden capture after json_object generation fix

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 3: Full validation gate + ratchet `EVAL_GATE_FLOOR`

**Files:**

- Modify: `README.md` (the three eval numbers in the CI-gate paragraph)

- [ ] **Step 1: Run the canonical validation gate**

Run: `pnpm check`
Expected: PASS (typecheck + lint + format:check + test all green; `capture-staleness` now passes).

> If `src/retrieval/index-corpus.test.ts` times out, re-run — it is a known load-sensitive Testcontainers flake, not a regression.

- [ ] **Step 2: Run the Promptfoo gate and read the pass rate**

Run: `pnpm run eval:gate`
Expected: prints a pass/fail summary. Record the aggregate pass rate (passing tests / 44).

- [ ] **Step 3: Ratchet the regression floor below the new pass rate**

The floor is a GitHub repo variable. Set it to just below the measured pass rate (a margin for refresh variance), never to the 70% target. Example if the new pass rate is 0.61:

```bash
gh variable set EVAL_GATE_FLOOR --body "0.55"
gh variable get EVAL_GATE_FLOOR
```

> If `gh` lacks repo-variable scope, note the value for the user to set in repo Settings → Secrets and variables → Actions → Variables.

- [ ] **Step 4: Update the README's three eval numbers**

In `README.md`, update the CI-gate paragraph (the line currently reading `current` ≈ 30% / `gateFloor` = 25% / `target` = 70% and the "28 of 32 answerable items over-refuse" clause) to the new measured `current`, the new `gateFloor`, the updated over-refusal count, and refresh the naive→full delta figures from `evals/golden/delta.json`. Keep `target` = 70%.

- [ ] **Step 5: Commit**

```bash
git add README.md
git commit -m "docs: ratchet EVAL_GATE_FLOOR + refresh eval numbers after over-refusal fix

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 4: Bookkeeping — strike the debt, record the finding

**Files:**

- Modify: `TECH_DEBT.md` (strike the 🔴 over-refusal item)
- Modify: `README.md` (tick the M3 roadmap line — may already be touched in Task 3; combine if so)
- Modify: `DECISIONS.md` (D5: record the json_schema-suppression finding)
- Modify: `evals/error-analysis/report.md` (correct the superseded Cluster-A root cause)
- Modify: `JOURNAL.md` (new diagnosis-first entry)

- [ ] **Step 1: Strike the 🔴 over-refusal item in `TECH_DEBT.md`**

Change the `## 🔴 Over-refusal — the generator returns zero claims` item: update its **Status** line to `Fixed` with the resolution — `response_format: json_schema → json_object` (D5 A/B spike), and the measured before/after over-refusal counts. Keep the entry but mark it resolved (the file's convention is "strike it when it's fixed").

- [ ] **Step 2: Tick the M3 roadmap line in `README.md`**

Check the over-refusal / D5 refuse-guard-fix line in the roadmap milestone checklist (`- [ ]` → `- [x]`).

- [ ] **Step 3: Record the finding in `DECISIONS.md` (D5)**

Append to the D5 entry: the error-analysis re-confirmation falsified the report's Cluster-A "verbatim-verification drop" root cause for the `-fast` model (`VERIFY_DROP=0`); the real cause was `json_schema` grammar-constrained decoding emitting empty claims; the fix is `json_object` mode; `relevanceFloor` remains deferred.

- [ ] **Step 4: Correct the superseded root cause in `evals/error-analysis/report.md`**

Add a dated note to Cluster A (§4) and the §5 tuning recommendation #1: the "verbatim-verification drop" root cause held for the deprecated `@cf/meta/llama-3.1-8b-instruct` model but is **superseded for `-fast`** — a later instrumented probe found `VERIFY_DROP=0` and located the loss at generation (empty claims under `json_schema`); fixed by the `json_object` swap. Do not delete the original analysis; mark the model-version boundary.

- [ ] **Step 5: Add a `JOURNAL.md` entry**

Add a diagnosis-first entry (matching the file's existing format/audience): the chain — plausible prior diagnosis (the guard drops paraphrased quotes) → distrust after the forced model swap → instrumented probe → falsification (`VERIFY_DROP=0`, 26/32 empty at generation) → isolating A/B spike (`json_schema` 24/32 empty vs `json_object` 0/32) → minimal one-line-ish fix. Title it around "the report blamed the guard; the A/B spike proved it was the decoding mode."

- [ ] **Step 6: Run `pnpm check` and commit**

Run: `pnpm check`
Expected: PASS (docs-only changes; format:check covers Markdown).

```bash
git add TECH_DEBT.md README.md DECISIONS.md evals/error-analysis/report.md JOURNAL.md
git commit -m "docs(m3): record over-refusal fix — strike debt, update D5/journal/report

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

---

## Task 5: (CONDITIONAL — only if Task 2 acceptance fails) Phase 2 two-shot exemplar

Run this **only** if Task 2's decision point sent you here (refusal recall dropped, over-refusal not reduced ≥50%, or a citation/fact regression). If Task 2 passed, **skip this task** — that is the correct disciplined outcome.

**Files:**

- Modify: `src/retrieval/generate/workers-ai.ts` (`SYSTEM` and/or `buildMessages` — add the two-shot exemplar)
- Test: `src/retrieval/generate/workers-ai.test.ts` (assert the exemplars are present)

- [ ] **Step 1: Pick a safe exemplar provision**

The answer exemplar must use the real claim shape `{ text, citation, quote }` (single `citation` string; `quote` load-bearing), and its asserted fact must be **non-numeric** and drawn from a **non-golden** corpus provision (all 27 golden `requiredCitations` are off-limits — e.g. NOT `790.03(h)(1)` misrepresentation, which is `g-misrepresent-policy`). List candidates:

```bash
node -e "const g=require('./evals/golden/golden.json').items; const gold=new Set(); for(const it of g) for(const c of (it.requiredCitations||[])) gold.add(c); const fs=require('child_process').execSync('PGPASSWORD=postgres psql -h 127.0.0.1 -p 5544 -U postgres -d postgres -t -A -c \"select distinct citation from chunks\"').toString().trim().split('\n'); console.log(fs.filter(c=>!gold.has(c.trim())).slice(0,40).join('\n'))"
```

Choose one qualitative (non-numeric) provision; fetch its exact body text from the DB to copy a verbatim `quote`.

- [ ] **Step 2: Write the failing test for the exemplars**

In `src/retrieval/generate/workers-ai.test.ts`, add:

```ts
it('includes a two-shot answer + refusal exemplar in the messages', () => {
  const msgs = buildMessages(ctx)
  const all = JSON.stringify(msgs)
  // an assistant exemplar demonstrating the real claim shape
  expect(all).toContain('"quote"')
  expect(all).toContain('"citation"')
  // a refusal exemplar demonstrating the refuse shape
  expect(all).toContain('"refused":true')
  // an assistant turn exists (two-shot, not just system+user)
  expect(msgs.some((m) => m.role === 'assistant')).toBe(true)
})
```

Import `buildMessages` in the test if not already: `import { WorkersAiGenerator, buildMessages, parseGeneration } from './workers-ai'`.

Run: `pnpm exec vitest run src/retrieval/generate/workers-ai.test.ts -t "two-shot"` — Expected: FAIL.

- [ ] **Step 3: Add the two-shot exemplar to `buildMessages`**

Insert, between the `system` turn and the real `user` turn, an example user turn + an example assistant turn (the answer exemplar, using the chosen non-golden non-numeric provision) and an example refusal pair. Keep the `SYSTEM` instruction otherwise unchanged. (Use the verbatim quote fetched in Step 1.)

- [ ] **Step 4: Run the test to verify it PASSES**

Run: `pnpm exec vitest run src/retrieval/generate/workers-ai.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit, then RE-RUN Task 2**

```bash
git add src/retrieval/generate/workers-ai.ts src/retrieval/generate/workers-ai.test.ts
git commit -m "fix(generate): add two-shot answer+refusal exemplar (Phase 2)

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>"
```

Then return to **Task 2** to re-measure. Iterate the exemplar only on evidence from the scorecard.

---

## Task 6: Finish the branch

- [ ] **Step 1: Confirm everything is green**

Run: `pnpm check && (set -a; . ./.env.evals.local; set +a; pnpm run eval:gate)`
Expected: `pnpm check` PASS; gate pass rate ≥ the new `EVAL_GATE_FLOOR`.

- [ ] **Step 2: Push and open the PR**

The branch `m3/over-refusal-generation-fix` tracks `main`. Use the finishing-a-development-branch skill, or:

```bash
git push -u origin m3/over-refusal-generation-fix
gh pr create --fill --base main
```

> First push of this branch may need `--no-verify` if the Lefthook pre-push range can't be computed (no remote ref yet) — CI runs `pnpm check` as the gate regardless. Run `pnpm check` locally first.

- [ ] **Step 3: (Optional) Live spot-check**

After CI green and (optionally) `pnpm run deploy`, verify the deployed surface returns a real cited card:

```bash
curl -s -X POST "$DEPLOY_URL/api/answer" -H 'content-type: application/json' \
  -d '{"question":"How many calendar days does an insurer have to acknowledge receipt of a claim?"}' | head -c 800
```

Expected: an `answered` card with claims citing `10 CCR § 2695.5(e)(1)`, not a refusal.

---

## Self-review (completed by plan author)

- **Spec coverage:** Phase-1 json_object swap + shared body (Task 1) · verify/prompt/parser unchanged (Task 1 scope guard) · eval:delta measurement + acceptance criteria (Task 2) · gate ratchet + README numbers (Task 3) · bookkeeping incl. report correction + JOURNAL (Task 4) · conditional Phase-2 two-shot with non-golden non-numeric exemplar (Task 5) · live spot-check (Task 6). All spec sections mapped.
- **Placeholder scan:** no TBD/TODO; every code step shows exact code; the one genuinely data-dependent value (the Phase-2 exemplar text) has an explicit derivation step (Task 5 Step 1) rather than a placeholder.
- **Type consistency:** `GENERATION_REQUEST_OPTS` defined in Task 1 Step 4, consumed in Steps 5–6; `buildMessages`/`parseGeneration`/`ClaimSchema` names match the source; `AiRunner.run(model, inputs)` matches `binding.ts`.
- **Ordering:** code → eval refresh (re-stamp) → full `pnpm check` is enforced; the interim `capture-staleness` failure is called out so it isn't mistaken for a regression.

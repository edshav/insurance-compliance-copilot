# Agentic Retrieval Loop + Query-Complexity Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the query-complexity gate and the orchestrated agentic retrieval loop that wrap the existing cheap-path `retrieve()` + `generateAnswer()`, completing the M1 retrieval backend.

**Architecture:** A pure heuristic router (`classifyComplexity`) routes single-clause queries to the cheap path (one retrieve + generate) and complex queries (multi-section / cross-reference / comparison) to a loop that decomposes the query, accumulates deduped passages across rounds, self-checks sufficiency via an LLM reasoner, and re-retrieves follow-ups until sufficient or bounded out — then hands the union to the unchanged refuse-guarded generator. The orchestrator depends on **injected** `retrieve`/`generate` callables so its control flow is unit-testable with zero DB.

**Tech Stack:** TypeScript, Vitest (`@testing-library` not needed here), Zod (Workers AI JSON validation), the existing `src/retrieval` fake/real adapter pattern. Reference spec: [docs/superpowers/specs/2026-06-09-agentic-retrieval-loop-design.md](../specs/2026-06-09-agentic-retrieval-loop-design.md).

---

## File Structure

```
src/retrieval/loop/
  router.ts                    # CREATE — classifyComplexity(), Complexity, RouteDecision (pure)
  router.test.ts               # CREATE — table-driven router tests
  params.ts                    # CREATE — LoopParams, DEFAULT_LOOP_PARAMS
  reasoner/
    types.ts                   # CREATE — LoopReasoner, LoopPlan, SufficiencyVerdict
    fake.ts                    # CREATE — FakeLoopReasoner (modes), FakeReasonerMode
    fake.test.ts               # CREATE — fake reasoner mode tests
    workers-ai.ts              # CREATE — WorkersAiLoopReasoner + parsePlan/parseAssess
    workers-ai.test.ts         # CREATE — mocked-fetch parse/repair/throw tests
  orchestrate.ts               # CREATE — answerQuestion(), AgenticDeps, AgenticResult
  orchestrate.test.ts          # CREATE — loop control-flow tests (no DB)
  orchestrate.e2e.test.ts      # CREATE — slim Testcontainers e2e
src/retrieval/providers.ts     # MODIFY — add selectLoopReasoner()
src/retrieval/providers.test.ts# MODIFY — add selectLoopReasoner cases
src/retrieval/answer-query.ts  # MODIFY — gate-aware via answerQuestion(); add formatRoute()
src/retrieval/answer-query.test.ts # MODIFY — add formatRoute cases
src/retrieval/index.ts         # MODIFY — re-export the loop surface
README.md · CLAUDE.md · docs/architecture.md · DECISIONS.md # MODIFY — status/landed notes
```

**Convention notes (deviations from the spec's file list, both deliberate):**

- No per-submodule `loop/index.ts` barrel — the `src/retrieval` domain uses a single barrel (`src/retrieval/index.ts`) that imports from files directly; `generate/`, `retrieve/`, etc. have no index.ts. We match that.
- `RouteDecision`/`Complexity` live in `router.ts` and `AgenticDeps`/`AgenticResult` in `orchestrate.ts` (next to their only producers), mirroring how `GenerateDeps` lives in `generate.ts` and `FusedHit` in `rrf.ts` — rather than a standalone `loop/types.ts`.
- Intra-domain imports are **relative** (`../generate/types`), never `#/retrieval/...` — the D8 import-boundary lint rule only restricts the `#/` alias, and every existing `src/retrieval` file uses relative internal imports.

---

## Task 1: Router (heuristic complexity gate)

**Files:**

- Create: `src/retrieval/loop/router.ts`
- Test: `src/retrieval/loop/router.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/loop/router.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { classifyComplexity } from './router'

describe('classifyComplexity', () => {
  it('routes a single-clause lookup to the cheap path with no signals', () => {
    expect(
      classifyComplexity('When must an insurer acknowledge a claim?'),
    ).toEqual({ complexity: 'cheap', signals: [] })
  })

  it('treats one section reference (with subsection) as cheap', () => {
    expect(classifyComplexity('What does 2695.5(e)(1) require?')).toEqual({
      complexity: 'cheap',
      signals: [],
    })
  })

  it('does not treat a bare conjunction as complex', () => {
    expect(
      classifyComplexity('Must the insurer acknowledge and respond?'),
    ).toEqual({ complexity: 'cheap', signals: [] })
  })

  it('counts repeated references to the same section once (cheap)', () => {
    expect(classifyComplexity('Explain 2695.7 and 2695.7(b).').complexity).toBe(
      'cheap',
    )
  })

  it('flags two distinct section references as complex', () => {
    const r = classifyComplexity('How do 2695.5 and 2695.7 differ?')
    expect(r.complexity).toBe('complex')
    expect(r.signals).toContain('multiple-sections')
    expect(r.signals).toContain('comparison')
  })

  it('flags a cross-reference phrase as complex', () => {
    expect(
      classifyComplexity('What is a claimant as defined in Section 2695.2?'),
    ).toEqual({ complexity: 'complex', signals: ['cross-reference'] })
  })

  it('flags comparison framing as complex', () => {
    expect(
      classifyComplexity('Does our SOP conflict with the settlement rule?'),
    ).toEqual({ complexity: 'complex', signals: ['comparison'] })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/loop/router.test.ts`
Expected: FAIL — `Failed to resolve import "./router"` (file does not exist yet).

- [ ] **Step 3: Write minimal implementation**

Create `src/retrieval/loop/router.ts`:

```ts
// src/retrieval/loop/router.ts

/** Whether a query takes the cheap path or escalates to the agentic loop. */
export type Complexity = 'cheap' | 'complex'

/** The routing verdict + the named signals that fired — for the demo cost story,
 *  debuggability, and a future OTel router-span attribute (M3). */
export type RouteDecision = { complexity: Complexity; signals: string[] }

/** Section/citation tokens like "790.03", "2695.7", "2695.12". The subsection
 *  tail ("(e)(1)") is ignored, so two references to the same section count once. */
const SECTION_TOKEN = /\b\d{3,4}\.\d{1,3}\b/g
/** Phrases that explicitly point at another provision — the loop's job (D13). */
const CROSS_REFERENCE =
  /\b(?:as defined in|pursuant to|subject to|referenced in)\b/i
/** Comparison / conflict framing — inherently multi-target. */
const COMPARISON =
  /\b(?:compare|comparison|versus|differ|difference|conflict|consistent with|contradict|reconcile)\b/i

/**
 * Pre-retrieval query-complexity gate (D3). Pure, deterministic, no I/O.
 * Single-clause / single-entity lookups match no signal → cheap path; any signal
 * → the full agentic loop. Deliberately high-precision: a bare conjunction
 * ("and") is NOT a signal — it would over-route common questions and defeat the
 * cost gate. The signal set is D5-tunable; a trained classifier can replace this
 * behind the identical signature once real query traces exist.
 */
export function classifyComplexity(query: string): RouteDecision {
  const signals: string[] = []
  const sections = new Set(query.match(SECTION_TOKEN) ?? [])
  if (sections.size >= 2) signals.push('multiple-sections')
  if (CROSS_REFERENCE.test(query)) signals.push('cross-reference')
  if (COMPARISON.test(query)) signals.push('comparison')
  return { complexity: signals.length > 0 ? 'complex' : 'cheap', signals }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/loop/router.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/loop/router.ts src/retrieval/loop/router.test.ts
git commit -m "$(cat <<'EOF'
feat(loop): heuristic query-complexity router

Pure classifyComplexity() routing single-clause lookups to the cheap path and
multi-section / cross-reference / comparison queries to the agentic loop.
Returns the matched signals for debuggability + the demo cost story. Bare
conjunctions deliberately excluded (too noisy); signal set D5-tunable.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 2: Reasoner types + FakeLoopReasoner

**Files:**

- Create: `src/retrieval/loop/reasoner/types.ts`
- Create: `src/retrieval/loop/reasoner/fake.ts`
- Test: `src/retrieval/loop/reasoner/fake.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/loop/reasoner/fake.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { FakeLoopReasoner } from './fake'

describe('FakeLoopReasoner', () => {
  it('alwaysSufficient (default): plan echoes the query, assess is immediately sufficient', async () => {
    const r = new FakeLoopReasoner()
    expect(await r.plan('a question')).toEqual({ queries: ['a question'] })
    expect(await r.assess('a question', [])).toEqual({
      sufficient: true,
      followups: [],
    })
  })

  it('decompose: plan splits on " and " into sub-queries', async () => {
    const r = new FakeLoopReasoner({ mode: 'decompose' })
    expect(await r.plan('duty to acknowledge and duty to settle')).toEqual({
      queries: ['duty to acknowledge', 'duty to settle'],
    })
  })

  it('decompose: a query without " and " stays a single query', async () => {
    const r = new FakeLoopReasoner({ mode: 'decompose' })
    expect(await r.plan('single duty')).toEqual({ queries: ['single duty'] })
  })

  it('needsFollowup: insufficient once (one follow-up), then sufficient', async () => {
    const r = new FakeLoopReasoner({ mode: 'needsFollowup' })
    expect(await r.assess('q', [])).toEqual({
      sufficient: false,
      followups: ['follow-up query'],
    })
    expect(await r.assess('q', [])).toEqual({ sufficient: true, followups: [] })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/loop/reasoner/fake.test.ts`
Expected: FAIL — `Failed to resolve import "./fake"`.

- [ ] **Step 3: Write minimal implementation**

Create `src/retrieval/loop/reasoner/types.ts`:

```ts
// src/retrieval/loop/reasoner/types.ts
import type { CitedPassage } from '../../generate/types'

/** 1..N retrieval queries — a rewrite of a vague query or a decomposition of a
 *  multi-part one. */
export type LoopPlan = { queries: string[] }

/** Self-check result: are the accumulated passages enough? If not, what to
 *  retrieve next (follow-up queries resolve cross-references). */
export type SufficiencyVerdict = { sufficient: boolean; followups: string[] }

/** The LLM "brain" of the loop — the only non-deterministic part. Two methods
 *  for D3's two verbs: "rewrites the query" (plan) + "self-checks sufficiency"
 *  (assess). Swappable: fake / Workers AI / Gemini-later. */
export interface LoopReasoner {
  readonly id: string
  plan(query: string): Promise<LoopPlan>
  assess(query: string, passages: CitedPassage[]): Promise<SufficiencyVerdict>
}
```

Create `src/retrieval/loop/reasoner/fake.ts`:

```ts
// src/retrieval/loop/reasoner/fake.ts
import type { CitedPassage } from '../../generate/types'
import type { LoopPlan, LoopReasoner, SufficiencyVerdict } from './types'

export type FakeReasonerMode =
  | 'alwaysSufficient'
  | 'needsFollowup'
  | 'decompose'

/**
 * Deterministic, credential-free LoopReasoner for CI/tests — the cred-free analog
 * of FakeGenerator. It performs NO reasoning; each mode drives one loop branch:
 *  - alwaysSufficient: plan echoes the query; assess is immediately sufficient.
 *  - decompose:        plan splits on " and " into sub-queries (multi-clause).
 *  - needsFollowup:    assess is insufficient on the FIRST call (one follow-up),
 *                      then sufficient — so the loop runs exactly one extra round.
 */
export class FakeLoopReasoner implements LoopReasoner {
  readonly id = 'fake-reasoner'
  private readonly mode: FakeReasonerMode
  private assessCalls = 0

  constructor(opts: { mode?: FakeReasonerMode } = {}) {
    this.mode = opts.mode ?? 'alwaysSufficient'
  }

  async plan(query: string): Promise<LoopPlan> {
    if (this.mode === 'decompose') {
      const parts = query
        .split(/\s+and\s+/i)
        .map((s) => s.trim())
        .filter(Boolean)
      return { queries: parts.length > 1 ? parts : [query] }
    }
    return { queries: [query] }
  }

  async assess(
    _query: string,
    _passages: CitedPassage[],
  ): Promise<SufficiencyVerdict> {
    if (this.mode === 'needsFollowup') {
      this.assessCalls += 1
      if (this.assessCalls === 1) {
        return { sufficient: false, followups: ['follow-up query'] }
      }
    }
    return { sufficient: true, followups: [] }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/loop/reasoner/fake.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/loop/reasoner/types.ts src/retrieval/loop/reasoner/fake.ts src/retrieval/loop/reasoner/fake.test.ts
git commit -m "$(cat <<'EOF'
feat(loop): LoopReasoner seam + FakeLoopReasoner

The swappable LLM brain of the loop (plan + assess), mirroring the Generator
seam. FakeLoopReasoner is deterministic and mode-configurable (alwaysSufficient
/ decompose / needsFollowup) so tests drive every loop branch with no network.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 3: WorkersAiLoopReasoner (real adapter)

**Files:**

- Create: `src/retrieval/loop/reasoner/workers-ai.ts`
- Test: `src/retrieval/loop/reasoner/workers-ai.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/loop/reasoner/workers-ai.test.ts`:

```ts
// src/retrieval/loop/reasoner/workers-ai.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WorkersAiLoopReasoner, parseAssess, parsePlan } from './workers-ai'

const okPlan = { queries: ['first sub-query', 'second sub-query'] }
const okAssess = { sufficient: false, followups: ['retrieve 2695.2'] }

function mockOnce(value: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => value,
    text: async () => JSON.stringify(value),
  }
}

describe('parsePlan', () => {
  it('reads result.response as an object', () => {
    expect(parsePlan({ result: { response: okPlan } })).toEqual(okPlan)
  })
  it('reads result.response as a JSON string', () => {
    expect(parsePlan({ result: { response: JSON.stringify(okPlan) } })).toEqual(
      okPlan,
    )
  })
  it('defaults a missing queries field to an empty plan', () => {
    expect(parsePlan({ result: { response: {} } })).toEqual({ queries: [] })
  })
  it('throws when there is no content', () => {
    expect(() => parsePlan({})).toThrow(/no content/i)
  })
  it('wraps a malformed JSON string in a domain error', () => {
    expect(() => parsePlan({ result: { response: 'not json {{' } })).toThrow(
      /not valid json/i,
    )
  })
})

describe('parseAssess', () => {
  it('reads a verdict object', () => {
    expect(parseAssess({ result: { response: okAssess } })).toEqual(okAssess)
  })
  it('defaults missing fields to insufficient with no follow-ups', () => {
    expect(parseAssess({ result: { response: {} } })).toEqual({
      sufficient: false,
      followups: [],
    })
  })
})

describe('WorkersAiLoopReasoner', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('plan() POSTs json_schema response_format and returns parsed queries', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: okPlan } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    expect(await r.plan('a multi-part question')).toEqual(okPlan)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ]
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/meta/llama-3.1-8b-instruct',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    expect(JSON.parse(init.body).response_format.type).toBe('json_schema')
  })

  it('assess() returns a parsed verdict', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockOnce({ result: { response: okAssess } })),
    )
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    expect(await r.assess('q', [])).toEqual(okAssess)
  })

  it('repairs once: retries after malformed output, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockOnce({ result: { response: 'not json {{' } }))
      .mockResolvedValueOnce(mockOnce({ result: { response: okPlan } }))
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    expect(await r.plan('q')).toEqual(okPlan)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws after persistent malformed output (two attempts)', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: 'still not json {{' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    await expect(r.plan('q')).rejects.toThrow(/unparseable/i)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws on a non-OK response (operational failure, not a refusal)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockOnce('nope', false, 500)),
    )
    const r = new WorkersAiLoopReasoner({ accountId: 'acct', apiToken: 'tok' })
    await expect(r.assess('q', [])).rejects.toThrow(/500/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/loop/reasoner/workers-ai.test.ts`
Expected: FAIL — `Failed to resolve import "./workers-ai"`.

- [ ] **Step 3: Write minimal implementation**

Create `src/retrieval/loop/reasoner/workers-ai.ts`:

```ts
// src/retrieval/loop/reasoner/workers-ai.ts
import { z } from 'zod'
import type { CitedPassage } from '../../generate/types'
import type { LoopPlan, LoopReasoner, SufficiencyVerdict } from './types'

export type WorkersAiReasonResponse = {
  result?: { response?: unknown }
  response?: unknown
}

export type WorkersAiReasonerConfig = {
  accountId: string
  apiToken: string
  model?: string
}

const PlanSchema = z.object({
  queries: z.array(z.string().min(1)).default([]),
})
const AssessSchema = z.object({
  sufficient: z.boolean().default(false),
  followups: z.array(z.string().min(1)).default([]),
})

const PLAN_JSON_SCHEMA = {
  type: 'object',
  properties: { queries: { type: 'array', items: { type: 'string' } } },
  required: ['queries'],
}
const ASSESS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    sufficient: { type: 'boolean' },
    followups: { type: 'array', items: { type: 'string' } },
  },
  required: ['sufficient'],
}

const PLAN_SYSTEM = [
  'You plan retrieval over California insurance claims-handling law.',
  'Given a question, return a small set of focused search queries that together cover it.',
  'Decompose a multi-part question into one query per part; rewrite a vague question into a precise one.',
  'Prefer 1-3 queries. Use the exact statute/section tokens (e.g. 2695.7) when the question names them.',
  'Return ONLY a JSON object: {"queries": ["...", "..."]}. No prose outside the JSON.',
].join(' ')

const ASSESS_SYSTEM = [
  'You check whether retrieved passages are sufficient to answer a question about California insurance claims-handling law.',
  'If the passages fully support an answer, set sufficient=true and return no followups.',
  'If something needed is missing (e.g. a cross-referenced section the passages point to but do not include), set sufficient=false and list focused follow-up search queries to retrieve it.',
  'Return ONLY a JSON object: {"sufficient": true|false, "followups": ["..."]}. No prose outside the JSON.',
].join(' ')

const REPAIR_NOTE =
  'Your previous response was not valid JSON matching the schema. Return ONLY a single valid JSON object now.'

/** Shared wrapped/bare/string-response handling (mirrors parseGeneration). */
function readResponse(json: WorkersAiReasonResponse): unknown {
  const raw = json.result?.response ?? json.response
  if (raw === undefined || raw === null) {
    throw new Error('Workers AI reasoner response had no content')
  }
  if (typeof raw === 'string') {
    try {
      return JSON.parse(raw)
    } catch (err) {
      throw new Error(
        `Workers AI reasoner response was not valid JSON: ${String(err)}`,
      )
    }
  }
  return raw
}

export function parsePlan(json: WorkersAiReasonResponse): LoopPlan {
  return { queries: PlanSchema.parse(readResponse(json)).queries }
}

export function parseAssess(json: WorkersAiReasonResponse): SufficiencyVerdict {
  const parsed = AssessSchema.parse(readResponse(json))
  return { sufficient: parsed.sufficient, followups: parsed.followups }
}

type Msg = { role: 'system' | 'user'; content: string }

export class WorkersAiLoopReasoner implements LoopReasoner {
  readonly id: string
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiReasonerConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/meta/llama-3.1-8b-instruct'
    this.id = this.model
  }

  async plan(query: string): Promise<LoopPlan> {
    return this.runWithRepair(
      [
        { role: 'system', content: PLAN_SYSTEM },
        { role: 'user', content: `Question: ${query}` },
      ],
      PLAN_JSON_SCHEMA,
      parsePlan,
    )
  }

  async assess(
    query: string,
    passages: CitedPassage[],
  ): Promise<SufficiencyVerdict> {
    const rendered =
      passages
        .map((p, i) => `[${i + 1}] ${p.citation}\n${p.text}`)
        .join('\n\n') || '(none)'
    return this.runWithRepair(
      [
        { role: 'system', content: ASSESS_SYSTEM },
        {
          role: 'user',
          content: `Question: ${query}\n\nRetrieved passages:\n${rendered}`,
        },
      ],
      ASSESS_JSON_SCHEMA,
      parseAssess,
    )
  }

  private async runWithRepair<T>(
    base: Msg[],
    jsonSchema: object,
    parse: (json: WorkersAiReasonResponse) => T,
  ): Promise<T> {
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const messages: Msg[] =
        attempt === 0 ? base : [...base, { role: 'user', content: REPAIR_NOTE }]
      const json = await this.call(messages, jsonSchema)
      try {
        return parse(json)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI reasoner returned unparseable output: ${String(lastErr)}`,
    )
  }

  private async call(
    messages: Msg[],
    jsonSchema: object,
  ): Promise<WorkersAiReasonResponse> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages,
        response_format: { type: 'json_schema', json_schema: jsonSchema },
        max_tokens: 512,
        temperature: 0.1,
      }),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI reasoner failed: ${res.status} ${await res.text()}`,
      )
    }
    return (await res.json()) as WorkersAiReasonResponse
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/loop/reasoner/workers-ai.test.ts`
Expected: PASS (12 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/loop/reasoner/workers-ai.ts src/retrieval/loop/reasoner/workers-ai.test.ts
git commit -m "$(cat <<'EOF'
feat(loop): WorkersAiLoopReasoner REST adapter + parsePlan/parseAssess

Two JSON-schema-constrained prompts (plan + assess) over a shared call/repair
loop, mirroring WorkersAiGenerator. Throws on hard failures (non-2xx, persistent
malformed JSON) — never degrades an operational failure into a quiet result.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 4: Orchestrator (params + answerQuestion + control-flow tests)

**Files:**

- Create: `src/retrieval/loop/params.ts`
- Create: `src/retrieval/loop/orchestrate.ts`
- Test: `src/retrieval/loop/orchestrate.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/loop/orchestrate.test.ts`:

```ts
// src/retrieval/loop/orchestrate.test.ts
import { describe, expect, it } from 'vitest'
import type { RetrievedChunk } from '../store/types'
import type { FusedHit } from '../retrieve/rrf'
import type { GroundedAnswer } from '../generate/types'
import type { LoopReasoner } from './reasoner/types'
import { answerQuestion } from './orchestrate'

function hit(chunkId: string, rerankScore = 0.9): FusedHit {
  const chunk: RetrievedChunk = {
    chunkId,
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.7',
    subsectionPath: [],
    citation: `10 CCR § ${chunkId}`,
    heading: null,
    contextPrefix: '',
    body: `body of ${chunkId}`,
    charCount: 10,
    source: {
      url: 'https://example.test',
      retrievedDate: '2026-06-09',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.7',
      sourceDocVersion: '1',
    },
  }
  return { chunk, rank: 1, rerankScore, rrfScore: 0.5, arms: ['dense'] }
}

const answered: GroundedAnswer = { kind: 'answered', answer: 'ok', claims: [] }

function recordingRetrieve(table: Record<string, FusedHit[]>) {
  const calls: string[] = []
  return {
    calls,
    fn: async (q: string): Promise<FusedHit[]> => {
      calls.push(q)
      return table[q] ?? []
    },
  }
}

function capturingGenerate(result: GroundedAnswer = answered) {
  const captured: { hits: FusedHit[] | null } = { hits: null }
  return {
    captured,
    fn: async (_q: string, hits: FusedHit[]): Promise<GroundedAnswer> => {
      captured.hits = hits
      return result
    },
  }
}

const unusedReasoner: LoopReasoner = {
  id: 'unused',
  async plan() {
    throw new Error('plan should not be called on the cheap path')
  },
  async assess() {
    throw new Error('assess should not be called on the cheap path')
  },
}

describe('answerQuestion', () => {
  it('cheap path: routes a single-clause query straight to retrieve+generate, no loop', async () => {
    const q = 'When must an insurer acknowledge a claim?'
    const r = recordingRetrieve({ [q]: [hit('c1')] })
    const g = capturingGenerate()
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: g.fn,
      reasoner: unusedReasoner,
    })
    expect(out.route.complexity).toBe('cheap')
    expect(out.iterations).toBe(1)
    expect(r.calls).toEqual([q])
    expect(out.answer).toBe(answered)
  })

  it('complex path: decomposes via plan, accumulates + dedupes hits, then generates', async () => {
    const r = recordingRetrieve({
      'q-a': [hit('A', 0.5)],
      'q-b': [hit('A', 0.9), hit('B', 0.7)],
    })
    const g = capturingGenerate()
    const reasoner: LoopReasoner = {
      id: 'decompose',
      async plan() {
        return { queries: ['q-a', 'q-b'] }
      },
      async assess() {
        return { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion('Compare 2695.5 and 2695.7 duties', {
      retrieve: r.fn,
      generate: g.fn,
      reasoner,
    })
    expect(out.route.complexity).toBe('complex')
    expect(r.calls).toEqual(['q-a', 'q-b'])
    const ids = g.captured.hits!.map((h) => h.chunk.chunkId)
    expect(ids).toEqual(['A', 'B'])
    expect(g.captured.hits![0].rerankScore).toBe(0.9)
  })

  it('complex path: loops on insufficiency until sufficient (iterations counts rounds)', async () => {
    const q = 'How do 2695.5 and 2695.7 differ?'
    const r = recordingRetrieve({ [q]: [hit('A')], followup: [hit('B')] })
    const g = capturingGenerate()
    let assessCalls = 0
    const reasoner: LoopReasoner = {
      id: 'followup-once',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        assessCalls += 1
        return assessCalls === 1
          ? { sufficient: false, followups: ['followup'] }
          : { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: g.fn,
      reasoner,
    })
    expect(out.iterations).toBe(2)
    expect(r.calls).toEqual([q, 'followup'])
    expect(g.captured.hits!.map((h) => h.chunk.chunkId).sort()).toEqual([
      'A',
      'B',
    ])
  })

  it('complex path: stops at maxIterations even if never sufficient', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({
      [q]: [hit('A')],
      f1: [hit('B')],
      f2: [hit('C')],
      f3: [hit('D')],
    })
    let n = 0
    const reasoner: LoopReasoner = {
      id: 'never',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        n += 1
        return { sufficient: false, followups: [`f${n}`] }
      },
    }
    const out = await answerQuestion(
      q,
      { retrieve: r.fn, generate: capturingGenerate().fn, reasoner },
      { maxIterations: 3 },
    )
    expect(out.iterations).toBe(3)
    expect(r.calls).toEqual([q, 'f1', 'f2'])
  })

  it('complex path: no-progress guard stops when a follow-up adds no new chunks', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({ [q]: [hit('A')], seen: [hit('A')] })
    const reasoner: LoopReasoner = {
      id: 'no-progress',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        return { sufficient: false, followups: ['seen'] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: capturingGenerate().fn,
      reasoner,
    })
    expect(out.iterations).toBe(2)
    expect(r.calls).toEqual([q, 'seen'])
  })

  it('complex path: empty plan falls back to retrieving the original query', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({ [q]: [hit('A')] })
    const reasoner: LoopReasoner = {
      id: 'empty-plan',
      async plan() {
        return { queries: [] }
      },
      async assess() {
        return { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: capturingGenerate().fn,
      reasoner,
    })
    expect(r.calls).toEqual([q])
    expect(out.route.complexity).toBe('complex')
  })

  it('passes a refusal straight through with the route + iteration count', async () => {
    const q = 'Compare 2695.5 and 2695.7'
    const r = recordingRetrieve({ [q]: [hit('A')] })
    const refusal: GroundedAnswer = {
      kind: 'refused',
      reason: 'no_verified_claims',
    }
    const reasoner: LoopReasoner = {
      id: 'suff',
      async plan(query) {
        return { queries: [query] }
      },
      async assess() {
        return { sufficient: true, followups: [] }
      },
    }
    const out = await answerQuestion(q, {
      retrieve: r.fn,
      generate: capturingGenerate(refusal).fn,
      reasoner,
    })
    expect(out.answer).toEqual(refusal)
    expect(out.route.complexity).toBe('complex')
    expect(out.iterations).toBe(1)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/loop/orchestrate.test.ts`
Expected: FAIL — `Failed to resolve import "./orchestrate"`.

- [ ] **Step 3: Write minimal implementation**

Create `src/retrieval/loop/params.ts`:

```ts
// src/retrieval/loop/params.ts

export type LoopParams = {
  /** Hard cap on retrieve rounds in the complex path. Placeholder — D5-tunable;
   *  conservative within D3's "3-10x cost" envelope. */
  maxIterations: number
  /** Max accumulated hits handed to assess()/generate(). Mirrors generate's
   *  contextTopN so the loop and the generator see the same passage budget. */
  contextCap: number
}

export const DEFAULT_LOOP_PARAMS: LoopParams = {
  maxIterations: 3,
  contextCap: 8,
}
```

Create `src/retrieval/loop/orchestrate.ts`:

```ts
// src/retrieval/loop/orchestrate.ts
import type { FusedHit } from '../retrieve/rrf'
import type { CitedPassage, GroundedAnswer } from '../generate/types'
import { classifyComplexity } from './router'
import type { RouteDecision } from './router'
import { DEFAULT_LOOP_PARAMS } from './params'
import type { LoopParams } from './params'
import type { LoopReasoner } from './reasoner/types'

/** Injected callables — the orchestrator never touches a DB pool itself, so its
 *  control flow is unit-testable offline — plus the LLM loop reasoner. */
export type AgenticDeps = {
  retrieve: (query: string) => Promise<FusedHit[]>
  generate: (query: string, hits: FusedHit[]) => Promise<GroundedAnswer>
  reasoner: LoopReasoner
}

export type AgenticResult = {
  answer: GroundedAnswer
  route: RouteDecision
  iterations: number // retrieve rounds run (cheap path = 1)
}

/** Project accumulated hits to the flat passage contract the reasoner consumes
 *  (the same shape generate.ts builds internally). */
function toPassages(hits: FusedHit[]): CitedPassage[] {
  return hits.map((h) => ({
    chunkId: h.chunk.chunkId,
    citation: h.chunk.citation,
    heading: h.chunk.heading,
    text: h.chunk.body,
    rerankScore: h.rerankScore,
  }))
}

function topHits(acc: Map<string, FusedHit>, cap: number): FusedHit[] {
  return [...acc.values()]
    .sort((a, b) => b.rerankScore - a.rerankScore)
    .slice(0, cap)
}

/**
 * Gate + agentic retrieval loop (D3). Single-clause queries take the cheap path
 * (one retrieve + generate, no loop). Complex queries (multi-section /
 * cross-reference / comparison) decompose via the reasoner, retrieve each, then
 * self-check sufficiency — re-retrieving follow-ups until sufficient or bounded
 * out (maxIterations, or a round that adds no new chunks). The existing refuse
 * guard inside `generate` fires unchanged over the accumulated passages.
 */
export async function answerQuestion(
  query: string,
  deps: AgenticDeps,
  params?: Partial<LoopParams>,
): Promise<AgenticResult> {
  const p = { ...DEFAULT_LOOP_PARAMS, ...params }
  const route = classifyComplexity(query)

  if (route.complexity === 'cheap') {
    const hits = await deps.retrieve(query)
    return { answer: await deps.generate(query, hits), route, iterations: 1 }
  }

  const accumulated = new Map<string, FusedHit>()
  const absorb = (hits: FusedHit[]): number => {
    let added = 0
    for (const h of hits) {
      const cur = accumulated.get(h.chunk.chunkId)
      if (!cur) {
        accumulated.set(h.chunk.chunkId, h)
        added += 1
      } else if (h.rerankScore > cur.rerankScore) {
        accumulated.set(h.chunk.chunkId, h) // keep the best-scored instance
      }
    }
    return added
  }

  // Round 1 — the planned queries (decompose / rewrite). An empty plan falls
  // back to the original query: a degenerate plan is a quality issue, not an
  // operational failure, and the original query is always a safe input.
  const plan = await deps.reasoner.plan(query)
  const planned = plan.queries.length > 0 ? plan.queries : [query]
  for (const q of planned) absorb(await deps.retrieve(q))
  let iterations = 1

  // Self-check / re-retrieve rounds, bounded three ways.
  while (iterations < p.maxIterations) {
    const verdict = await deps.reasoner.assess(
      query,
      toPassages(topHits(accumulated, p.contextCap)),
    )
    if (verdict.sufficient || verdict.followups.length === 0) break
    let added = 0
    for (const q of verdict.followups) added += absorb(await deps.retrieve(q))
    iterations += 1
    if (added === 0) break // no-progress guard
  }

  return {
    answer: await deps.generate(query, topHits(accumulated, p.contextCap)),
    route,
    iterations,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/loop/orchestrate.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/loop/params.ts src/retrieval/loop/orchestrate.ts src/retrieval/loop/orchestrate.test.ts
git commit -m "$(cat <<'EOF'
feat(loop): answerQuestion orchestrator (gate + agentic loop)

Routes cheap queries to one retrieve+generate; complex queries decompose via
plan(), accumulate deduped hits across rounds, self-check via assess(), and
re-retrieve follow-ups until sufficient or bounded out (maxIterations /
no-progress). Depends on injected retrieve/generate callables so the control
flow is fully unit-testable with no DB. Refuse guard fires unchanged.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 5: Wire the reasoner into the provider selector

**Files:**

- Modify: `src/retrieval/providers.ts`
- Test: `src/retrieval/providers.test.ts`

- [ ] **Step 1: Write the failing test**

In `src/retrieval/providers.test.ts`, change the import line at the top from:

```ts
import { selectEmbedder, selectGenerator, selectReranker } from './providers'
```

to:

```ts
import {
  selectEmbedder,
  selectGenerator,
  selectLoopReasoner,
  selectReranker,
} from './providers'
```

Then add these three tests inside the existing `describe(...)` block (after the last `selectGenerator` test, before the closing `})`):

```ts
it('returns the fake loop reasoner when LOOP_REASONER=fake', () => {
  vi.stubEnv('LOOP_REASONER', 'fake')
  expect(selectLoopReasoner().id).toBe('fake-reasoner')
})

it('builds the Workers AI loop reasoner from CLOUDFLARE_* env', () => {
  vi.stubEnv('LOOP_REASONER', '')
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', 'acct')
  vi.stubEnv('CLOUDFLARE_API_TOKEN', 'tok')
  expect(selectLoopReasoner().id).toBe('@cf/meta/llama-3.1-8b-instruct')
})

it('throws when loop-reasoner creds are missing and not fake', () => {
  vi.stubEnv('LOOP_REASONER', '')
  vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '')
  vi.stubEnv('CLOUDFLARE_API_TOKEN', '')
  expect(() => selectLoopReasoner()).toThrow(/LOOP_REASONER=fake/)
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/providers.test.ts`
Expected: FAIL — `selectLoopReasoner is not a function` / no export named `selectLoopReasoner`.

- [ ] **Step 3: Write minimal implementation**

In `src/retrieval/providers.ts`, add these imports after the existing generate imports (after the `import type { Generator } from './generate/types'` line):

```ts
import { FakeLoopReasoner } from './loop/reasoner/fake'
import { WorkersAiLoopReasoner } from './loop/reasoner/workers-ai'
import type { LoopReasoner } from './loop/reasoner/types'
```

Then add this selector at the end of the file (after `selectGenerator`):

```ts
/** Fake when LOOP_REASONER=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectLoopReasoner(): LoopReasoner {
  if (process.env.LOOP_REASONER === 'fake') return new FakeLoopReasoner()
  return new WorkersAiLoopReasoner(
    cloudflareCreds('loop reasoning', 'LOOP_REASONER'),
  )
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/providers.test.ts`
Expected: PASS (all existing tests + 3 new).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/providers.ts src/retrieval/providers.test.ts
git commit -m "$(cat <<'EOF'
feat(loop): selectLoopReasoner provider selector (LOOP_REASONER env)

Mirrors selectEmbedder/Reranker/Generator: LOOP_REASONER=fake -> FakeLoopReasoner,
else WorkersAiLoopReasoner from CLOUDFLARE_* creds.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 6: Make `answer:query` gate-aware

**Files:**

- Modify: `src/retrieval/answer-query.ts`
- Test: `src/retrieval/answer-query.test.ts`

The existing `formatAnswer` and its tests are unchanged. We add `formatRoute` and rewire the CLI block to route through `answerQuestion`. No `package.json` change — the `answer:query` script already points at this file.

- [ ] **Step 1: Write the failing test**

In `src/retrieval/answer-query.test.ts`, change the import line from:

```ts
import { formatAnswer } from './answer-query'
```

to:

```ts
import { formatAnswer, formatRoute } from './answer-query'
```

Then add this `describe` block after the existing `describe('formatAnswer', ...)` block:

```ts
describe('formatRoute', () => {
  it('renders the cheap path with no signals', () => {
    expect(formatRoute({ complexity: 'cheap', signals: [] }, 1)).toBe(
      'path=cheap iterations=1',
    )
  })

  it('renders the complex path with its signals', () => {
    expect(
      formatRoute(
        { complexity: 'complex', signals: ['multiple-sections', 'comparison'] },
        2,
      ),
    ).toBe('path=complex (signals: multiple-sections, comparison) iterations=2')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/answer-query.test.ts`
Expected: FAIL — no export named `formatRoute`.

- [ ] **Step 3: Write minimal implementation**

Replace the entire contents of `src/retrieval/answer-query.ts` with:

```ts
// src/retrieval/answer-query.ts
import { pathToFileURL } from 'node:url'
import { createPool } from './store/client'
import {
  selectEmbedder,
  selectGenerator,
  selectLoopReasoner,
  selectReranker,
} from './providers'
import { retrieve } from './retrieve/retrieve'
import { generateAnswer } from './generate/generate'
import { answerQuestion } from './loop/orchestrate'
import type { RouteDecision } from './loop/router'
import type { GroundedAnswer } from './generate/types'

/** Human-legible rendering of a grounded answer or refusal. */
export function formatAnswer(result: GroundedAnswer): string {
  if (result.kind === 'refused') {
    return `REFUSED [${result.reason}]${result.detail ? `: ${result.detail}` : ''}`
  }
  const cites = result.claims
    .map((c, i) => `  [${i + 1}] ${c.citation} — "${c.quote}"`)
    .join('\n')
  return `${result.answer}\n\nCitations:\n${cites}`
}

/** One-line route summary: which path the gate chose, why, and how many retrieve
 *  rounds ran. */
export function formatRoute(route: RouteDecision, iterations: number): string {
  const signals =
    route.signals.length > 0 ? ` (signals: ${route.signals.join(', ')})` : ''
  return `path=${route.complexity}${signals} iterations=${iterations}`
}

// CLI entry: `pnpm run answer:query "<question>"`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const query = process.argv.slice(2).join(' ').trim()
  if (!query) {
    console.error('usage: pnpm run answer:query "<question>"')
    process.exit(1)
  }
  const pool = createPool()
  const embedder = selectEmbedder()
  const reranker = selectReranker()
  const generator = selectGenerator()
  const reasoner = selectLoopReasoner()
  try {
    const result = await answerQuestion(query, {
      retrieve: (q) => retrieve(pool, { embedder, reranker }, q),
      generate: (q, hits) => generateAnswer(q, hits, { generator }),
      reasoner,
    })
    console.log(formatRoute(result.route, result.iterations))
    console.log(formatAnswer(result.answer))
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/answer-query.test.ts`
Expected: PASS (existing `formatAnswer` tests + 2 new `formatRoute` tests).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/answer-query.ts src/retrieval/answer-query.test.ts
git commit -m "$(cat <<'EOF'
feat(loop): make answer:query gate-aware via answerQuestion

The CLI now routes through the complexity gate + agentic loop and prints a route
line (path + matched signals + iteration count) above the cited answer/refusal.
Cheap queries render identically to before; complex queries run the loop.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 7: Re-export the loop surface from the retrieval barrel

**Files:**

- Modify: `src/retrieval/index.ts`

This task has no new unit test — it widens the public `#/retrieval` surface; correctness is proven by `typecheck` (the re-exports must resolve) and the full suite still passing.

- [ ] **Step 1: Add the loop exports**

Append to the end of `src/retrieval/index.ts`:

```ts
export type { Complexity, RouteDecision } from './loop/router'
export { classifyComplexity } from './loop/router'
export type { LoopParams } from './loop/params'
export { DEFAULT_LOOP_PARAMS } from './loop/params'
export type {
  LoopPlan,
  SufficiencyVerdict,
  LoopReasoner,
} from './loop/reasoner/types'
export { FakeLoopReasoner } from './loop/reasoner/fake'
export type { FakeReasonerMode } from './loop/reasoner/fake'
export {
  WorkersAiLoopReasoner,
  parsePlan,
  parseAssess,
} from './loop/reasoner/workers-ai'
export type { AgenticDeps, AgenticResult } from './loop/orchestrate'
export { answerQuestion } from './loop/orchestrate'
```

- [ ] **Step 2: Verify it typechecks and lints clean**

Run: `pnpm run typecheck && pnpm run lint`
Expected: PASS — every re-export resolves; no unused/boundary violations.

- [ ] **Step 3: Verify the full unit suite still passes**

Run: `pnpm exec vitest run src/retrieval/loop src/retrieval/providers.test.ts src/retrieval/answer-query.test.ts`
Expected: PASS (router 7, fake 4, workers-ai 12, orchestrate 7, providers, answer-query).

- [ ] **Step 4: Commit**

```bash
git add src/retrieval/index.ts
git commit -m "$(cat <<'EOF'
feat(loop): export loop surface from the #/retrieval barrel

classifyComplexity, answerQuestion, LoopReasoner + adapters, params, and types.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 8: Slim end-to-end test (Testcontainers + all fakes)

**Files:**

- Create: `src/retrieval/loop/orchestrate.e2e.test.ts`

**Prerequisite:** the local container runtime (Colima) must be running, exactly like the other `src/retrieval` e2e/integration suites (DECISIONS D22). `colima start` if it is not.

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/loop/orchestrate.e2e.test.ts`:

```ts
// src/retrieval/loop/orchestrate.e2e.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import type { TestDb } from '../store/testdb'
import { startTestDb } from '../store/testdb'
import { upsertChunks } from '../store/chunk-store'
import { FakeEmbedder } from '../embedder/fake'
import { FakeReranker } from '../reranker/fake'
import { retrieve } from '../retrieve/retrieve'
import { FakeGenerator } from '../generate/fake'
import { generateAnswer } from '../generate/generate'
import { FakeLoopReasoner } from './reasoner/fake'
import { answerQuestion } from './orchestrate'

function chunkFixture(section: string, sub: string, body: string): Chunk {
  return {
    id: `ccr-${section}-${sub}`,
    anchor: {
      path: {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section,
        subsectionPath: [sub],
      },
      citation: `10 CCR § ${section}(${sub})`,
    },
    contextPrefix: `10 CCR § ${section}; subsection (${sub}):`,
    segments: [
      { citation: `10 CCR § ${section}(${sub})`, role: 'anchor', text: body },
    ],
    text: body,
    embeddingInput: `10 CCR § ${section}; subsection (${sub}):\n${body}`,
    charCount: body.length,
    source: {
      url: `https://example.test/${section}`,
      retrievedDate: '2026-06-09',
      instrument: '10 CCR',
      sectionLabel: `§ ${section}`,
      sourceDocVersion: '1',
    },
  }
}

describe('answerQuestion (e2e: index -> route(complex) -> loop -> generate)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = [
    chunkFixture(
      '2695.5',
      'a',
      'The insurer shall acknowledge receipt of the claim communication.',
    ),
    chunkFixture(
      '2695.7',
      'b',
      'The insurer shall settle the claim promptly and fairly.',
    ),
  ]

  beforeAll(async () => {
    db = await startTestDb()
    const vectors = await embedder.embed(
      chunks.map((c) => c.embeddingInput),
      'document',
    )
    await upsertChunks(db.pool, chunks, {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('routes a comparison query to the complex path and returns an answered result', async () => {
    const reranker = new FakeReranker()
    const out = await answerQuestion(
      'Compare how the insurer must acknowledge versus settle the claim.',
      {
        retrieve: (q) => retrieve(db.pool, { embedder, reranker }, q),
        generate: (q, hits) =>
          generateAnswer(q, hits, { generator: new FakeGenerator() }),
        reasoner: new FakeLoopReasoner(),
      },
    )
    expect(out.route.complexity).toBe('complex')
    expect(out.route.signals).toContain('comparison')
    expect(out.iterations).toBeGreaterThanOrEqual(1)
    expect(out.answer.kind).toBe('answered')
  })
})
```

- [ ] **Step 2: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/loop/orchestrate.e2e.test.ts`
Expected: PASS (1 test). The query routes complex via the `comparison` signal ("compare"/"versus"); the real hybrid retrieve over the indexed store returns the two seeded chunks (they share the query's content words), the fake reasoner reports sufficiency, and the fake generator produces a verifiable answer.

If it fails with a container/socket error (`Could not find a working container runtime`), Colima is not running — `colima start`, then re-run.

- [ ] **Step 3: Commit**

```bash
git add src/retrieval/loop/orchestrate.e2e.test.ts
git commit -m "$(cat <<'EOF'
test(loop): slim e2e index -> route(complex) -> loop -> generate (fakes)

Proves the gate + loop seam end to end over a real pgvector store: a comparison
query routes complex, the real hybrid retrieve feeds the loop, and the refuse-
guarded generator returns an answered result. Offline-green (all adapters fake).

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 9: Documentation + final validation gate

**Files:**

- Modify: `README.md`, `CLAUDE.md`, `docs/architecture.md`, `DECISIONS.md`

Update the docs so the roadmap and status reflect that this slice landed (the docs are graded deliverables — keep them honest). Use the exact replacements below; if a surrounding phrase has drifted, match intent.

- [ ] **Step 1: Check off the roadmap box (README.md)**

Change this line:

```md
- [ ] Agentic retrieval loop + query-complexity gate
```

to:

```md
- [x] Agentic retrieval loop + query-complexity gate
```

- [ ] **Step 2: Update the README `answer:query` paragraph**

Find the paragraph beginning `` `pnpm run answer:query "<question>"` runs the cheap-path retrieve → generate`` and replace it with:

```md
`pnpm run answer:query "<question>"` runs the full gate-aware pipeline: the query-complexity gate routes single-clause lookups to the cheap path (one hybrid retrieve → generate) and multi-section / cross-reference / comparison queries to the agentic loop (decompose → retrieve → self-check sufficiency → re-retrieve), then generates a grounded answer with section-level citations under the refuse-if-unsupported guard. It prints a route line (`path=cheap|complex`, matched signals, iteration count) then the cited answer or `REFUSED [reason]`. `EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake` runs fully offline (deterministic, no creds); set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI embedder + reranker + generator + loop reasoner.
```

- [ ] **Step 3: Update the README M1 status blurb**

In the `## Roadmap` intro and the top-of-file `> **Status:**` note, the M1 retrieval-backend bullet is now fully checked. In the `### Local development` paragraph that says "the retrieval core is next", change "the retrieval core is next" to "the retrieval backend (ingest → hybrid retrieve → rerank → cited generation → refuse guard, behind the agentic loop + complexity gate) is complete; M2 (the review workbench) is next".

- [ ] **Step 4: Update CLAUDE.md status + command + layout**

In `CLAUDE.md`:

a. In the `## Status` paragraph, change the clause describing the agentic loop as next. Replace:

```md
the **agentic retrieval loop** (retrieval-as-a-tool: decide what/when to retrieve, rewrite the query, self-check sufficiency) is next.
```

with:

```md
the **agentic retrieval loop + query-complexity gate** has landed (`src/retrieval/loop/`: heuristic `classifyComplexity` router + orchestrated `answerQuestion` loop — decompose → retrieve → self-check sufficiency → re-retrieve, gated so single-clause lookups stay on the cheap path). M1's retrieval backend is complete; **M2 (the review workbench)** is next.
```

b. In the `answer:query` command bullet, append after the existing description: `The pipeline is now gate-aware —`answer:query`routes cheap vs. the agentic loop automatically and prints the chosen path; add`LOOP_REASONER=fake` to the offline env set.`

c. In the `### Layout` paragraph, update the `src/retrieval` subfolder list to include `loop/` — change `(`embedder/`, `store/`, `reranker/`, `retrieve/`, `generate/`)` to `(`embedder/`, `store/`, `reranker/`, `retrieve/`, `generate/`, `loop/`)`.

- [ ] **Step 5: Update docs/architecture.md**

In the **Agentic retrieval loop** bullet of Layer 1, append a landed-note in the same style as the hybrid-retrieval bullet's `_(Landed: …)_`:

```md
_(Landed: `src/retrieval/loop` — a pure heuristic `classifyComplexity` gate routes single-clause queries to the cheap path and multi-section / cross-reference / comparison queries to `answerQuestion`, an orchestrated loop that decomposes the query, accumulates deduped passages, self-checks sufficiency, and re-retrieves follow-ups (bounded by max-iterations + a no-progress guard) before the unchanged refuse-guarded generate. The loop runs on the orchestrated substrate with a swappable `LoopReasoner` (fake / Workers AI); the Gemini tool-calling substrate is the M3 swap, D18.)_
```

- [ ] **Step 6: Add a landed note to DECISIONS.md D3**

At the end of the **D3** section (after the GraphRAG-rejected paragraph), add:

```md
**Landed (this slice).** The gate + loop are built in `src/retrieval/loop/`. The router is a **pure heuristic** (`classifyComplexity`: ≥2 distinct section tokens / cross-reference phrases / comparison framing → complex; everything else cheap) — **not** the named TF-IDF/SVM, deliberately: a trained classifier needs labeled query traces that don't exist until M3 error-analysis, so training one now would invent labels up front against the error-analysis-first discipline; the interface is identical, so a classifier drops in later. The loop is **orchestrated** (deterministic control flow; `plan`/`assess` are LLM sub-steps behind a swappable `LoopReasoner`), not yet a Gemini tool-calling agent — that substrate is the M3 swap (D18), and it's a substrate change, not a logic rewrite. Routing is pre-retrieval only for v1; cheap→complex escalation-on-low-confidence is left as a marked extension point (it needs the D5-tuned relevance floor).
```

- [ ] **Step 7: Run the full validation gate**

Run: `pnpm check`
Expected: PASS — typecheck, oxlint, `oxfmt --check`, and the full Vitest suite (including the new loop unit tests + the e2e, with Colima running). If `oxfmt --check` flags any new file, run `pnpm run format` and re-stage.

- [ ] **Step 8: Commit**

```bash
git add README.md CLAUDE.md docs/architecture.md DECISIONS.md
git commit -m "$(cat <<'EOF'
docs: mark agentic loop + complexity gate landed; close M1 retrieval backend

Roadmap box checked; README answer:query made gate-aware; CLAUDE.md status +
layout updated; architecture.md L1 landed-note; DECISIONS D3 landed note
(heuristic router vs. deferred TF-IDF/SVM; orchestrated loop vs. M3 Gemini).

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Final verification

After all tasks, confirm the slice is green and self-contained:

- [ ] `pnpm check` passes end to end (Colima running for the e2e).
- [ ] `EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake pnpm run answer:query "Compare 2695.5 and 2695.7 settlement duties"` prints `path=complex (signals: multiple-sections, comparison) iterations=…` then a cited answer or `REFUSED […]` — proving the offline gate-aware CLI works against a locally-indexed store (run `db:migrate` + `index:corpus` with `EMBEDDER=fake` first if the store is empty).
- [ ] `EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake pnpm run answer:query "When must an insurer acknowledge a claim?"` prints `path=cheap iterations=1` then the answer — proving the cheap path is unchanged.

## Notes for the implementer

- **TDD is non-negotiable here:** every task is failing-test-first. The router and orchestrator are pure/ injected-dependency by design specifically so their tests need no network and no DB.
- **Operational failures throw; they are never refusals.** The `WorkersAiLoopReasoner` throws on non-2xx and on JSON unparseable-after-repair, exactly like `WorkersAiGenerator`. Do not catch these into a quiet empty plan/verdict — that would let an outage masquerade as "sufficient" and silently truncate retrieval.
- **Don't widen the reasoner's job.** `plan`/`assess` return data; all branching lives in `orchestrate.ts`. Keep the reasoner a thin adapter.
- **The cheap path must stay byte-for-byte equivalent** to the prior `answer:query` output for single-clause queries except for the new leading `path=cheap iterations=1` route line.

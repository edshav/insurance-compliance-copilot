# Generative-UI Answer Cards Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the M2 answer-card slice — `POST /api/answer` running the gate-aware M1 pipeline in the Worker over `env.AI` binding adapters, assembled server-side into a typed `AnswerCardPayload` (claims + cited passages + source links + impact view), rendered by new workbench components that replace the scaffold index page.

**Architecture:** Thick server view-model (approved spec: [2026-06-11-m2-answer-cards-design.md](../specs/2026-06-11-m2-answer-cards-design.md)). Two additive M1 extensions (`CitedPassage.sourceUrl`, `AgenticResult.passages`) make the card assemblable; a new `#/workbench` domain owns pure impact-matching + payload assembly; four small `env.AI` binding adapters reuse the existing exported parse helpers; React components stay purely presentational.

**Tech Stack:** TanStack Start (React) on Cloudflare Workers · TanStack Query (`useMutation`) · Tailwind v4 + shadcn/ui (card, badge, collapsible, input, skeleton, alert) · Zod · Vitest (+ first jsdom component tests with `@testing-library/react`).

**Branch:** `m2/answer-cards` (already created; the design spec is its first commit).

**Conventions that apply to every task:**

- Commits end with `Co-Authored-By: Claude Fable 5 <noreply@anthropic.com>`.
- Lefthook pre-commit runs oxlint+oxfmt on staged files — if a commit fails on formatting, run `pnpm run format` and re-stage.
- `pnpm check` = typecheck + lint + format:check + test; the e2e tests (`*.e2e.test.ts`) need the local Colima docker socket (they run under plain `pnpm test`).
- Import-boundary rule (D8): from outside a domain, import `#/retrieval` / `#/workbench` / `#/artifact` / `#/shared` — never `#/<domain>/<internal>`. Within a domain, use relative imports.
- In `src/workbench` and all components, imports from `#/retrieval` must be **type-only** (`import type`) — the `#/retrieval` index re-exports `createPool`, which imports `pg`; a runtime import would drag `pg` toward the client bundle.

---

### Task 1: `CitedPassage.sourceUrl` (M1 extension 1)

**Files:**

- Modify: `src/retrieval/generate/types.ts` (the `CitedPassage` type)
- Modify: `src/retrieval/generate/generate.ts` (`toCitedPassages`)
- Test: `src/retrieval/generate/generate.test.ts` (new describe block)
- Modify (fixture fixes): `src/retrieval/generate/fake.test.ts`, `src/retrieval/generate/verify.test.ts`, `src/retrieval/generate/workers-ai.test.ts`, and any other file `tsc` flags for a missing `sourceUrl` in a `CitedPassage` literal (check `src/retrieval/loop/reasoner/workers-ai.test.ts`, `src/retrieval/loop/orchestrate.test.ts`)

- [ ] **Step 1: Write the failing test**

Append to `src/retrieval/generate/generate.test.ts`:

```ts
import type { FusedHit } from '../retrieve/rrf'

const srcHit = (chunkId: string, url: string): FusedHit => ({
  chunk: {
    chunkId,
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.5',
    subsectionPath: ['e'],
    citation: '10 CCR § 2695.5(e)',
    heading: null,
    contextPrefix: 'ctx',
    body: 'the insurer shall acknowledge notice of claim within fifteen days',
    charCount: 64,
    source: {
      url,
      retrievedDate: '2026-06-01',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: 'v1',
    },
  },
  rank: 1,
  rrfScore: 0.5,
  arms: ['dense'],
  rerankScore: 1,
})

describe('toCitedPassages provenance', () => {
  it('projects sourceUrl from the chunk source', () => {
    const [p] = toCitedPassages([srcHit('c1', 'https://law.test/c1')])
    expect(p.sourceUrl).toBe('https://law.test/c1')
  })
})
```

If the file already imports `FusedHit` or has a conflicting helper name, adapt the import/name — keep the assertions identical. `toCitedPassages` is exported from `./generate`; add it to the existing import if missing.

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/retrieval/generate/generate.test.ts`
Expected: FAIL — TS error `Property 'sourceUrl' does not exist on type 'CitedPassage'`.

- [ ] **Step 3: Implement**

In `src/retrieval/generate/types.ts`, extend `CitedPassage`:

```ts
/** One retrieved passage projected for generation + verification. `text` is the
 *  chunk body — what the model quotes from and what verification matches against.
 *  `sourceUrl` is display provenance (the official source the chunk was ingested
 *  from); the generator prompt never reads it. */
export type CitedPassage = {
  chunkId: string
  citation: string
  heading: string | null
  text: string
  rerankScore: number
  sourceUrl: string
}
```

In `src/retrieval/generate/generate.ts`, extend the projection:

```ts
export function toCitedPassages(hits: FusedHit[]): CitedPassage[] {
  return hits.map((h) => ({
    chunkId: h.chunk.chunkId,
    citation: h.chunk.citation,
    heading: h.chunk.heading,
    text: h.chunk.body,
    rerankScore: h.rerankScore,
    sourceUrl: h.chunk.source.url,
  }))
}
```

- [ ] **Step 4: Fix the fixtures typecheck flags**

Run: `pnpm run typecheck`
Every flagged `CitedPassage` object literal (expected in `src/retrieval/generate/fake.test.ts`, `verify.test.ts`, `workers-ai.test.ts`, possibly `src/retrieval/loop/reasoner/workers-ai.test.ts` and `orchestrate.test.ts`) gains a `sourceUrl: 'https://law.test/<chunkId>'` field. Mechanical addition only — change no assertions.

- [ ] **Step 5: Run the full gate**

Run: `pnpm run typecheck && pnpm vitest run src/retrieval`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/retrieval
git commit -m "feat(retrieval): CitedPassage carries sourceUrl provenance for the answer card"
```

---

### Task 2: `AgenticResult.passages` (M1 extension 2)

**Files:**

- Modify: `src/retrieval/loop/orchestrate.ts`
- Test: `src/retrieval/loop/orchestrate.test.ts` (new describe block)

- [ ] **Step 1: Write the failing tests**

Append to `src/retrieval/loop/orchestrate.test.ts` (reuse the file's existing `FusedHit` fixture helper if one exists; otherwise add this one — uniquely named to avoid collisions):

```ts
const evidenceHit = (chunkId: string, score: number): FusedHit => ({
  chunk: {
    chunkId,
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.5',
    subsectionPath: ['e'],
    citation: '10 CCR § 2695.5(e)',
    heading: null,
    contextPrefix: 'ctx',
    body: `body of ${chunkId}`,
    charCount: 16,
    source: {
      url: `https://law.test/${chunkId}`,
      retrievedDate: '2026-06-01',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: 'v1',
    },
  },
  rank: 1,
  rrfScore: 0.5,
  arms: ['dense'],
  rerankScore: score,
})

describe('evidence passages on the result', () => {
  const answered: GroundedAnswer = { kind: 'answered', answer: 'a', claims: [] }

  it('cheap path returns the retrieved hits as passages', async () => {
    const hits = [evidenceHit('c1', 2), evidenceHit('c2', 1)]
    const result = await answerQuestion(
      'what is the acknowledgement deadline?',
      {
        retrieve: async () => hits,
        generate: async () => answered,
        reasoner: new FakeLoopReasoner(),
      },
    )
    expect(result.passages.map((p) => p.chunkId)).toEqual(['c1', 'c2'])
    expect(result.passages[0].sourceUrl).toBe('https://law.test/c1')
  })

  it('loop path returns the capped accumulated evidence handed to generate', async () => {
    const result = await answerQuestion(
      'Compare 2695.5 versus 2695.7 deadlines',
      {
        retrieve: async () => [evidenceHit('low', 1), evidenceHit('high', 2)],
        generate: async () => answered,
        reasoner: new FakeLoopReasoner({ mode: 'decompose' }),
      },
      { contextCap: 1 },
    )
    // cap bites: two hits accumulated, only the best-scored survives
    expect(result.passages.map((p) => p.chunkId)).toEqual(['high'])
  })
})
```

Add any missing imports at the top of the file (`FakeLoopReasoner` from `./reasoner/fake`, `GroundedAnswer` from `../generate/types`, `FusedHit` from `../retrieve/rrf`) — the file very likely has most already.

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm vitest run src/retrieval/loop/orchestrate.test.ts`
Expected: FAIL — `Property 'passages' does not exist on type 'AgenticResult'`.

- [ ] **Step 3: Implement**

In `src/retrieval/loop/orchestrate.ts`:

Extend the result type (add the import of `CitedPassage` to the existing type imports from `'../generate/types'`):

```ts
export type AgenticResult = {
  answer: GroundedAnswer
  /** The exact evidence set handed to the final generate call (post-cap) — the
   *  card renders it ("cited passage + source links") and M3 faithfulness evals
   *  must score against it, not a re-retrieval. */
  passages: CitedPassage[]
  route: RouteDecision
  iterations: number // retrieve rounds run (cheap path = 1)
}
```

Cheap path — replace the early return:

```ts
if (route.complexity === 'cheap') {
  const hits = await deps.retrieve(query)
  return {
    answer: await deps.generate(query, hits),
    passages: toCitedPassages(hits),
    route,
    iterations: 1,
  }
}
```

Loop tail — replace the final return:

```ts
const finalHits = topHits(accumulated, p.contextCap)
return {
  answer: await deps.generate(query, finalHits),
  passages: toCitedPassages(finalHits),
  route,
  iterations,
}
```

- [ ] **Step 4: Run tests**

Run: `pnpm vitest run src/retrieval/loop`
Expected: PASS (existing orchestrate tests untouched — the new field is additive; `answer-query.ts` ignores it).

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/loop
git commit -m "feat(loop): AgenticResult returns the evidence passages handed to generate"
```

---

### Task 3: Export the shared LLM constants + extract reasoner message builders

Pure refactor — no behavior change; existing tests are the safety net. The binding adapters (Tasks 4–5) import these.

**Files:**

- Modify: `src/retrieval/generate/workers-ai.ts`
- Modify: `src/retrieval/loop/reasoner/workers-ai.ts`

- [ ] **Step 1: Export the generate-side constants**

In `src/retrieval/generate/workers-ai.ts`, add `export` to two existing declarations (no other change):

```ts
export const RESPONSE_JSON_SCHEMA = {
```

```ts
export const REPAIR_NOTE =
```

- [ ] **Step 2: Extract + export the reasoner message builders**

In `src/retrieval/loop/reasoner/workers-ai.ts`:

Export the constants and the message type:

```ts
export const PLAN_JSON_SCHEMA = {
```

```ts
export const ASSESS_JSON_SCHEMA = {
```

```ts
export const REPAIR_NOTE =
```

```ts
export type ReasonerMessage = { role: 'system' | 'user'; content: string }
```

(Replace the private `type Msg = ...` alias with `ReasonerMessage` everywhere in the file.)

Add the two builders (extracted verbatim from the class methods), above the class:

```ts
export function buildPlanMessages(query: string): ReasonerMessage[] {
  return [
    { role: 'system', content: PLAN_SYSTEM },
    { role: 'user', content: `Question: ${query}` },
  ]
}

export function buildAssessMessages(
  query: string,
  passages: CitedPassage[],
): ReasonerMessage[] {
  const rendered =
    passages
      .map((p, i) => `[${i + 1}] ${p.citation}\n${p.text}`)
      .join('\n\n') || '(none)'
  return [
    { role: 'system', content: ASSESS_SYSTEM },
    {
      role: 'user',
      content: `Question: ${query}\n\nRetrieved passages:\n${rendered}`,
    },
  ]
}
```

Refactor the class methods to delegate:

```ts
  async plan(query: string): Promise<LoopPlan> {
    return this.runWithRepair(buildPlanMessages(query), PLAN_JSON_SCHEMA, parsePlan)
  }

  async assess(
    query: string,
    passages: CitedPassage[],
  ): Promise<SufficiencyVerdict> {
    return this.runWithRepair(
      buildAssessMessages(query, passages),
      ASSESS_JSON_SCHEMA,
      parseAssess,
    )
  }
```

- [ ] **Step 3: Verify no behavior change**

Run: `pnpm run typecheck && pnpm vitest run src/retrieval`
Expected: PASS, zero test edits.

- [ ] **Step 4: Commit**

```bash
git add src/retrieval
git commit -m "refactor(retrieval): export LLM prompts/schemas + reasoner message builders for binding adapters"
```

---

### Task 4: `AiRunner` seam + BindingEmbedder + BindingReranker

**Files:**

- Create: `src/retrieval/ai-binding.ts`
- Create: `src/retrieval/embedder/binding.ts`, Test: `src/retrieval/embedder/binding.test.ts`
- Create: `src/retrieval/reranker/binding.ts`, Test: `src/retrieval/reranker/binding.test.ts`
- Modify: `src/retrieval/index.ts`

- [ ] **Step 1: Create the structural seam**

`src/retrieval/ai-binding.ts`:

```ts
// src/retrieval/ai-binding.ts

/** Minimal structural view of the Workers AI binding (`env.AI`). Deliberately
 *  NOT the generated `Ai` type: its `run()` is generic over the model-catalog
 *  keys, which would couple this domain to worker-configuration.d.ts and force
 *  tests to construct catalog-typed mocks. The route casts `env.AI` to this
 *  seam; the runtime `.run` is the same function either way. */
export type AiRunner = {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>
}
```

- [ ] **Step 2: Write the failing embedder tests**

`src/retrieval/embedder/binding.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest'
import { BindingEmbedder } from './binding'

describe('BindingEmbedder', () => {
  it('runs the default model via the binding and parses the bare {data} shape', async () => {
    const run = vi.fn().mockResolvedValue({ data: [[0.1, 0.2]] })
    const e = new BindingEmbedder({ run })
    const vecs = await e.embed(['q'], 'query')
    expect(run).toHaveBeenCalledWith('@cf/baai/bge-m3', { text: ['q'] })
    expect(vecs).toEqual([[0.1, 0.2]])
    expect(e.id).toBe('@cf/baai/bge-m3')
    expect(e.dim).toBe(1024)
  })

  it('throws when the binding returns no embeddings', async () => {
    const e = new BindingEmbedder({ run: vi.fn().mockResolvedValue({}) })
    await expect(e.embed(['q'], 'query')).rejects.toThrow(/no embeddings/)
  })
})
```

- [ ] **Step 3: Run to verify failure**

Run: `pnpm vitest run src/retrieval/embedder/binding.test.ts`
Expected: FAIL — cannot resolve `./binding`.

- [ ] **Step 4: Implement BindingEmbedder**

`src/retrieval/embedder/binding.ts`:

```ts
// src/retrieval/embedder/binding.ts
import type { AiRunner } from '../ai-binding'
import type { Embedder, EmbedMode } from './types'
import { parseEmbeddings } from './workers-ai'
import type { WorkersAiResponse } from './workers-ai'

/** env.AI-binding embedder (D11 co-located path) for QUERY-scale inputs — one
 *  call per embed, no token budgeting. Corpus indexing stays on the REST
 *  WorkersAiEmbedder + planBatches (the CLI path). */
export class BindingEmbedder implements Embedder {
  readonly id: string
  readonly dim: number
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string; dim?: number } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/baai/bge-m3'
    this.dim = opts.dim ?? 1024
  }

  async embed(texts: string[], _mode: EmbedMode): Promise<number[][]> {
    const out = await this.ai.run(this.id, { text: texts })
    return parseEmbeddings(out as WorkersAiResponse)
  }
}
```

- [ ] **Step 5: Write the failing reranker tests**

`src/retrieval/reranker/binding.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest'
import { BindingReranker } from './binding'

describe('BindingReranker', () => {
  it('runs the default model and parses the bare {response} shape', async () => {
    const run = vi.fn().mockResolvedValue({
      response: [
        { id: 1, score: 0.9 },
        { id: 0, score: 0.2 },
      ],
    })
    const r = new BindingReranker({ run })
    const out = await r.rerank('q', ['a', 'b'], 2)
    expect(run).toHaveBeenCalledWith('@cf/baai/bge-reranker-base', {
      query: 'q',
      contexts: [{ text: 'a' }, { text: 'b' }],
      top_k: 2,
    })
    expect(out).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.2 },
    ])
  })

  it('omits top_k when topN is not given', async () => {
    const run = vi.fn().mockResolvedValue({ response: [] })
    await new BindingReranker({ run }).rerank('q', ['a'])
    expect(run).toHaveBeenCalledWith('@cf/baai/bge-reranker-base', {
      query: 'q',
      contexts: [{ text: 'a' }],
    })
  })

  it('throws when the binding returns no results', async () => {
    const r = new BindingReranker({ run: vi.fn().mockResolvedValue({}) })
    await expect(r.rerank('q', ['a'])).rejects.toThrow(/no results/)
  })
})
```

Run: `pnpm vitest run src/retrieval/reranker/binding.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 6: Implement BindingReranker**

`src/retrieval/reranker/binding.ts`:

```ts
// src/retrieval/reranker/binding.ts
import type { AiRunner } from '../ai-binding'
import type { Reranker, RerankResult } from './types'
import { parseRerank } from './workers-ai'
import type { WorkersAiRerankResponse } from './workers-ai'

/** env.AI-binding reranker (D11 co-located path); REST WorkersAiReranker
 *  remains the CLI path. */
export class BindingReranker implements Reranker {
  readonly id: string
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/baai/bge-reranker-base'
  }

  async rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    const inputs: Record<string, unknown> = {
      query,
      contexts: documents.map((text) => ({ text })),
    }
    if (topN !== undefined) inputs.top_k = topN
    const out = await this.ai.run(this.id, inputs)
    return parseRerank(out as WorkersAiRerankResponse)
  }
}
```

- [ ] **Step 7: Export from the public surface**

In `src/retrieval/index.ts`, add beside the existing embedder/reranker exports:

```ts
export type { AiRunner } from './ai-binding'
export { BindingEmbedder } from './embedder/binding'
export { BindingReranker } from './reranker/binding'
```

- [ ] **Step 8: Run tests**

Run: `pnpm vitest run src/retrieval/embedder src/retrieval/reranker && pnpm run typecheck`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/retrieval
git commit -m "feat(retrieval): env.AI binding adapters for embed + rerank (AiRunner seam)"
```

---

### Task 5: BindingGenerator + BindingLoopReasoner

**Files:**

- Create: `src/retrieval/generate/binding.ts`, Test: `src/retrieval/generate/binding.test.ts`
- Create: `src/retrieval/loop/reasoner/binding.ts`, Test: `src/retrieval/loop/reasoner/binding.test.ts`
- Modify: `src/retrieval/index.ts`

- [ ] **Step 1: Write the failing generator tests**

`src/retrieval/generate/binding.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest'
import { BindingGenerator } from './binding'
import type { GenerationContext } from './types'

const ctx: GenerationContext = {
  query: 'q',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)',
      heading: null,
      text: 'the insurer shall acknowledge notice of claim within fifteen days',
      rerankScore: 1,
      sourceUrl: 'https://law.test/c1',
    },
  ],
}

const goodResponse = {
  response: {
    refused: false,
    claims: [
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)',
        quote: 'acknowledge notice of claim within fifteen days',
      },
    ],
  },
}

describe('BindingGenerator', () => {
  it('parses a structured bare response and sends the json_schema format', async () => {
    const run = vi.fn().mockResolvedValue(goodResponse)
    const g = new BindingGenerator({ run })
    const out = await g.generate(ctx)
    expect(out).toEqual({
      refused: false,
      claims: goodResponse.response.claims,
    })
    const [model, inputs] = run.mock.calls[0]
    expect(model).toBe('@cf/meta/llama-3.1-8b-instruct')
    expect(inputs).toMatchObject({
      response_format: { type: 'json_schema' },
      max_tokens: 2048,
      temperature: 0.1,
    })
  })

  it('retries once with a repair note on unparseable output', async () => {
    const run = vi
      .fn()
      .mockResolvedValueOnce({ response: 'not json' })
      .mockResolvedValueOnce(goodResponse)
    const g = new BindingGenerator({ run })
    const out = await g.generate(ctx)
    expect(out.refused).toBe(false)
    expect(run).toHaveBeenCalledTimes(2)
    const secondMessages = (
      run.mock.calls[1][1] as { messages: { content: string }[] }
    ).messages
    expect(secondMessages.at(-1)?.content).toMatch(/not valid JSON/)
  })

  it('throws after two unparseable attempts', async () => {
    const run = vi.fn().mockResolvedValue({ response: 'still not json' })
    const g = new BindingGenerator({ run })
    await expect(g.generate(ctx)).rejects.toThrow(/unparseable/)
    expect(run).toHaveBeenCalledTimes(2)
  })
})
```

Run: `pnpm vitest run src/retrieval/generate/binding.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 2: Implement BindingGenerator**

`src/retrieval/generate/binding.ts`:

```ts
// src/retrieval/generate/binding.ts
import type { AiRunner } from '../ai-binding'
import type { Generator, GenerationContext, RawGeneration } from './types'
import {
  buildMessages,
  parseGeneration,
  REPAIR_NOTE,
  RESPONSE_JSON_SCHEMA,
} from './workers-ai'
import type { WorkersAiGenResponse } from './workers-ai'

/** env.AI-binding generator (D11 cheap path in-Worker); prompts, schema, and
 *  parsing are single-sourced from the REST adapter so the two transports
 *  cannot drift. */
export class BindingGenerator implements Generator {
  readonly id: string
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/meta/llama-3.1-8b-instruct'
  }

  async generate(ctx: GenerationContext): Promise<RawGeneration> {
    const base = buildMessages(ctx)
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const messages =
        attempt === 0
          ? base
          : [...base, { role: 'user' as const, content: REPAIR_NOTE }]
      const out = (await this.ai.run(this.id, {
        messages,
        response_format: {
          type: 'json_schema',
          json_schema: RESPONSE_JSON_SCHEMA,
        },
        max_tokens: 2048,
        temperature: 0.1,
      })) as WorkersAiGenResponse
      try {
        return parseGeneration(out)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI binding generation returned unparseable output: ${String(lastErr)}`,
    )
  }
}
```

Run: `pnpm vitest run src/retrieval/generate/binding.test.ts` — Expected: PASS.

- [ ] **Step 3: Write the failing reasoner tests**

`src/retrieval/loop/reasoner/binding.test.ts`:

```ts
import { describe, expect, it, vi } from 'vitest'
import { BindingLoopReasoner } from './binding'

describe('BindingLoopReasoner', () => {
  it('plan: sends the plan schema and parses queries', async () => {
    const run = vi.fn().mockResolvedValue({ response: { queries: ['a', 'b'] } })
    const r = new BindingLoopReasoner({ run })
    const plan = await r.plan('compare a and b')
    expect(plan).toEqual({ queries: ['a', 'b'] })
    const [model, inputs] = run.mock.calls[0]
    expect(model).toBe('@cf/meta/llama-3.1-8b-instruct')
    expect(inputs).toMatchObject({
      response_format: { type: 'json_schema' },
      max_tokens: 512,
    })
  })

  it('assess: renders passages into the prompt and parses the verdict', async () => {
    const run = vi
      .fn()
      .mockResolvedValue({ response: { sufficient: false, followups: ['f'] } })
    const r = new BindingLoopReasoner({ run })
    const verdict = await r.assess('q', [
      {
        chunkId: 'c1',
        citation: '10 CCR § 2695.5(e)',
        heading: null,
        text: 'passage text',
        rerankScore: 1,
        sourceUrl: 'https://law.test/c1',
      },
    ])
    expect(verdict).toEqual({ sufficient: false, followups: ['f'] })
    const messages = (
      run.mock.calls[0][1] as { messages: { content: string }[] }
    ).messages
    expect(messages.at(-1)?.content).toContain('passage text')
  })

  it('retries once then throws on persistently unparseable output', async () => {
    const run = vi.fn().mockResolvedValue({ response: 'nope' })
    const r = new BindingLoopReasoner({ run })
    await expect(r.plan('q')).rejects.toThrow(/unparseable/)
    expect(run).toHaveBeenCalledTimes(2)
  })
})
```

Run: `pnpm vitest run src/retrieval/loop/reasoner/binding.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 4: Implement BindingLoopReasoner**

`src/retrieval/loop/reasoner/binding.ts`:

```ts
// src/retrieval/loop/reasoner/binding.ts
import type { AiRunner } from '../../ai-binding'
import type { CitedPassage } from '../../generate/types'
import type { LoopPlan, LoopReasoner, SufficiencyVerdict } from './types'
import {
  ASSESS_JSON_SCHEMA,
  buildAssessMessages,
  buildPlanMessages,
  parseAssess,
  parsePlan,
  PLAN_JSON_SCHEMA,
  REPAIR_NOTE,
} from './workers-ai'
import type { ReasonerMessage, WorkersAiReasonResponse } from './workers-ai'

/** env.AI-binding loop reasoner; prompts, schemas, and parsing single-sourced
 *  from the REST adapter so the two transports cannot drift. */
export class BindingLoopReasoner implements LoopReasoner {
  readonly id: string
  private readonly ai: AiRunner

  constructor(ai: AiRunner, opts: { model?: string } = {}) {
    this.ai = ai
    this.id = opts.model ?? '@cf/meta/llama-3.1-8b-instruct'
  }

  async plan(query: string): Promise<LoopPlan> {
    return this.runWithRepair(
      buildPlanMessages(query),
      PLAN_JSON_SCHEMA,
      parsePlan,
    )
  }

  async assess(
    query: string,
    passages: CitedPassage[],
  ): Promise<SufficiencyVerdict> {
    return this.runWithRepair(
      buildAssessMessages(query, passages),
      ASSESS_JSON_SCHEMA,
      parseAssess,
    )
  }

  private async runWithRepair<T>(
    base: ReasonerMessage[],
    jsonSchema: object,
    parse: (json: WorkersAiReasonResponse) => T,
  ): Promise<T> {
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const messages: ReasonerMessage[] =
        attempt === 0 ? base : [...base, { role: 'user', content: REPAIR_NOTE }]
      const out = (await this.ai.run(this.id, {
        messages,
        response_format: { type: 'json_schema', json_schema: jsonSchema },
        max_tokens: 512,
        temperature: 0.1,
      })) as WorkersAiReasonResponse
      try {
        return parse(out)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI binding reasoner returned unparseable output: ${String(lastErr)}`,
    )
  }
}
```

- [ ] **Step 5: Export from the public surface**

In `src/retrieval/index.ts`, beside the corresponding existing exports:

```ts
export { BindingGenerator } from './generate/binding'
export { BindingLoopReasoner } from './loop/reasoner/binding'
```

- [ ] **Step 6: Run the retrieval suite**

Run: `pnpm vitest run src/retrieval && pnpm run typecheck`
Expected: PASS.

- [ ] **Step 7: Commit**

```bash
git add src/retrieval
git commit -m "feat(retrieval): env.AI binding adapters for generate + loop reasoner"
```

---

### Task 6: Typed seed export from `#/artifact`

The Worker can't `fs`-read the fixture; a bundled, schema-validated import is the Worker-safe path.

**Files:**

- Modify: `tsconfig.json` (add `resolveJsonModule`)
- Create: `src/artifact/seed.ts`
- Modify: `src/artifact/index.ts`
- Test: `src/artifact/seed.validate.test.ts` (one added test)

- [ ] **Step 1: Write the failing test**

Append inside the existing describe (or as a top-level `it`) in `src/artifact/seed.validate.test.ts`:

```ts
it('exports the parsed seed register for runtime consumers (acmeRegister)', async () => {
  const { acmeRegister } = await import('./seed')
  expect(acmeRegister.artifactId).toBe('acme-first-party-claims-sop')
  expect(acmeRegister.rows.length).toBeGreaterThan(0)
})
```

Run: `pnpm vitest run src/artifact/seed.validate.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 2: Enable JSON modules**

In `tsconfig.json` `compilerOptions`, under "Bundler mode", add:

```json
    "resolveJsonModule": true,
```

- [ ] **Step 3: Implement the seed module**

`src/artifact/seed.ts`:

```ts
// src/artifact/seed.ts
import raw from './fixtures/acme-first-party-sop.json'
import { complianceRegisterSchema } from './register-schema'
import type { ComplianceRegister } from './register-schema'

/** The committed demo register, schema-validated at module init so a bad edit
 *  fails loudly everywhere it is imported (Worker route included) — never a
 *  best-effort partial register. */
export const acmeRegister: ComplianceRegister =
  complianceRegisterSchema.parse(raw)
```

In `src/artifact/index.ts`, add:

```ts
export { acmeRegister } from './seed'
```

- [ ] **Step 4: Run tests**

Run: `pnpm vitest run src/artifact && pnpm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tsconfig.json src/artifact
git commit -m "feat(artifact): bundled, schema-validated acmeRegister seed export"
```

---

### Task 7: `#/workbench` domain — types + impact matching

**Files:**

- Modify: `package.json` (imports map)
- Modify: `.oxlintrc.json` (boundary regex)
- Create: `src/workbench/types.ts`
- Create: `src/workbench/impact.ts`, Test: `src/workbench/impact.test.ts`
- Create: `src/workbench/index.ts`

- [ ] **Step 1: Register the domain**

In `package.json` `imports`, after the `#/artifact` entry:

```json
    "#/workbench": "./src/workbench/index.ts",
```

In `.oxlintrc.json`, extend the boundary regex (one word added):

```json
                "regex": "^#/(shared|ingest|retrieval|artifact|workbench|agent|evals|observability)/.+",
```

- [ ] **Step 2: Create the card types**

`src/workbench/types.ts`:

```ts
// src/workbench/types.ts
// Type-only imports from #/retrieval — its index re-exports pg-backed runtime;
// type imports erase, keeping this domain client-bundle-safe.
import type { RefusalReason } from '#/retrieval'
import type { ConformanceStatus } from '#/artifact'

/** One evidence passage as the card renders it ("cited passage + source link"). */
export type CardPassage = {
  chunkId: string
  citation: string // display string, e.g. "10 CCR § 2695.5(e)(1)"
  heading: string | null
  text: string // full chunk body — the cited passage
  sourceUrl: string // official source (leginfo / Cornell LII)
}

/** One verified claim; `quote` is a verbatim substring of its passage's text
 *  (the verifier snaps it to the exact source span). `chunkId` joins to
 *  CardPassage. */
export type CardClaim = {
  text: string
  citation: string
  quote: string
  chunkId: string
}

export type ImpactMatch = {
  claimCitation: string // formatted, as displayed on the claim
  controllingCitation: string // formatted from the row's CitationPath
  precision: 'exact' | 'claim-narrower' | 'claim-broader'
}

/** A register row the answer's cited law touches — the impact view's unit.
 *  `rowId` is the future HITL-diff / audit target. */
export type ImpactRow = {
  rowId: string
  clauseRef: string
  clauseText: string
  status: ConformanceStatus
  matches: ImpactMatch[]
}

export type CardRoute = {
  complexity: 'cheap' | 'complex'
  signals: string[]
  iterations: number
}

/** The card view-model — the generative-UI contract (D23): the M3 streaming
 *  agent emits this same shape as a tool-call result. */
export type AnswerCardPayload =
  | {
      kind: 'answered'
      question: string
      answer: string
      claims: CardClaim[]
      passages: CardPassage[] // the evidence set the generator actually saw
      impact: ImpactRow[]
      route: CardRoute
    }
  | {
      kind: 'refused'
      question: string
      reason: RefusalReason
      detail?: string
      route: CardRoute
    }
```

- [ ] **Step 3: Write the failing impact tests**

`src/workbench/impact.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { matchImpact } from './impact'
import type { CitationPath } from '#/shared'
import type {
  ComplianceRegister,
  ConformanceStatus,
  RegisterRow,
} from '#/artifact'

const cite = (
  section: string,
  subs: string[] = [],
  instrument: CitationPath['instrument'] = '10 CCR',
): CitationPath => ({
  jurisdiction: 'CA',
  instrument,
  section,
  subsectionPath: subs,
})

const row = (
  id: string,
  status: ConformanceStatus,
  cites: CitationPath[],
): RegisterRow => ({
  id,
  clauseRef: `§${id}`,
  clauseText: `clause ${id}`,
  controllingCitations: cites,
  status,
})

const reg = (rows: RegisterRow[]): ComplianceRegister => ({
  artifactId: 'r',
  title: 't',
  jurisdiction: 'CA',
  version: '1',
  synthetic: true,
  provenanceNote: 'test register',
  rows,
})

describe('matchImpact', () => {
  it('matches identical paths as exact, with formatted citations', () => {
    const out = matchImpact(
      [cite('2695.5', ['e', '1'])],
      reg([row('ack', 'conflict', [cite('2695.5', ['e', '1'])])]),
    )
    expect(out).toHaveLength(1)
    expect(out[0].rowId).toBe('ack')
    expect(out[0].matches).toEqual([
      {
        claimCitation: '10 CCR § 2695.5(e)(1)',
        controllingCitation: '10 CCR § 2695.5(e)(1)',
        precision: 'exact',
      },
    ])
  })

  it('matches a deeper claim as claim-narrower', () => {
    const out = matchImpact(
      [cite('2695.5', ['e', '1'])],
      reg([row('a', 'conforms', [cite('2695.5', ['e'])])]),
    )
    expect(out[0].matches[0].precision).toBe('claim-narrower')
  })

  it('matches a shallower claim as claim-broader', () => {
    const out = matchImpact(
      [cite('2695.5')],
      reg([row('a', 'conforms', [cite('2695.5', ['e', '2'])])]),
    )
    expect(out[0].matches[0].precision).toBe('claim-broader')
  })

  it('does not match different sections, instruments, or diverging subsections', () => {
    const register = reg([
      row('other-section', 'conflict', [cite('2695.7', ['b'])]),
      row('other-instrument', 'conflict', [cite('2695.5', ['e'], 'Ins. Code')]),
      row('diverging', 'conflict', [cite('2695.5', ['b'])]),
    ])
    expect(matchImpact([cite('2695.5', ['e'])], register)).toEqual([])
  })

  it('sorts conflict first, then not_assessed, then conforms; ties by clauseRef', () => {
    const c = [cite('2695.5', ['e'])]
    const out = matchImpact(
      c,
      reg([
        row('z-conforms', 'conforms', c),
        row('b-conflict', 'conflict', c),
        row('m-unassessed', 'not_assessed', c),
        row('a-conflict', 'conflict', c),
      ]),
    )
    expect(out.map((r) => r.rowId)).toEqual([
      'a-conflict',
      'b-conflict',
      'm-unassessed',
      'z-conforms',
    ])
  })

  it('returns one match per claim-citation/controlling-citation pair', () => {
    const out = matchImpact(
      [cite('2695.5', ['e']), cite('2695.5', ['e', '1'])],
      reg([row('a', 'conflict', [cite('2695.5', ['e'])])]),
    )
    expect(out[0].matches).toHaveLength(2)
  })
})
```

Run: `pnpm vitest run src/workbench/impact.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 4: Implement impact matching**

`src/workbench/impact.ts`:

```ts
// src/workbench/impact.ts
import { formatCitation } from '#/shared'
import type { CitationPath } from '#/shared'
import type { ComplianceRegister } from '#/artifact'
import type { ImpactMatch, ImpactRow } from './types'

/** a is a (non-strict) prefix of b. */
function isPrefix(a: string[], b: string[]): boolean {
  return a.length <= b.length && a.every((seg, i) => seg === b[i])
}

/** The spec's bidirectional citation-prefix rule: same instrument + section,
 *  and one subsectionPath is a prefix of the other. Null = no overlap. */
function precisionOf(
  claim: CitationPath,
  controlling: CitationPath,
): ImpactMatch['precision'] | null {
  if (claim.instrument !== controlling.instrument) return null
  if (claim.section !== controlling.section) return null
  if (claim.subsectionPath.length === controlling.subsectionPath.length) {
    return isPrefix(claim.subsectionPath, controlling.subsectionPath)
      ? 'exact'
      : null
  }
  if (claim.subsectionPath.length > controlling.subsectionPath.length) {
    return isPrefix(controlling.subsectionPath, claim.subsectionPath)
      ? 'claim-narrower'
      : null
  }
  return isPrefix(claim.subsectionPath, controlling.subsectionPath)
    ? 'claim-broader'
    : null
}

const STATUS_ORDER = { conflict: 0, not_assessed: 1, conforms: 2 } as const

/**
 * The impact view's matcher: which register rows (SOP clauses) are controlled
 * by law the answer cited. Pure. Conflict rows sort first so the workbench
 * leads with what needs attention; non-matching rows are excluded (the panel
 * renders an explicit empty state instead).
 */
export function matchImpact(
  claimCitations: CitationPath[],
  register: ComplianceRegister,
): ImpactRow[] {
  const rows: ImpactRow[] = []
  for (const row of register.rows) {
    const matches: ImpactMatch[] = []
    for (const claim of claimCitations) {
      for (const controlling of row.controllingCitations) {
        const precision = precisionOf(claim, controlling)
        if (precision) {
          matches.push({
            claimCitation: formatCitation(claim),
            controllingCitation: formatCitation(controlling),
            precision,
          })
        }
      }
    }
    if (matches.length > 0) {
      rows.push({
        rowId: row.id,
        clauseRef: row.clauseRef,
        clauseText: row.clauseText,
        status: row.status,
        matches,
      })
    }
  }
  rows.sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      a.clauseRef.localeCompare(b.clauseRef),
  )
  return rows
}
```

- [ ] **Step 5: Create the public surface**

`src/workbench/index.ts`:

```ts
// Public surface for the workbench domain (#/workbench).
export type {
  AnswerCardPayload,
  CardClaim,
  CardPassage,
  CardRoute,
  ImpactMatch,
  ImpactRow,
} from './types'
// Re-exported so components import one domain for all card-rendering types.
export type { ConformanceStatus } from '#/artifact'
export { matchImpact } from './impact'
```

- [ ] **Step 6: Run tests**

Run: `pnpm vitest run src/workbench && pnpm run typecheck && pnpm run lint`
Expected: PASS (lint proves the boundary regex change is well-formed).

- [ ] **Step 7: Commit**

```bash
git add package.json .oxlintrc.json src/workbench
git commit -m "feat(workbench): #/workbench domain — card payload types + impact matching"
```

---

### Task 8: `assemblePayload`

**Files:**

- Create: `src/workbench/assemble.ts`, Test: `src/workbench/assemble.test.ts`
- Modify: `src/workbench/index.ts`

- [ ] **Step 1: Write the failing tests**

`src/workbench/assemble.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { acmeRegister } from '#/artifact'
import type { AgenticResult, CitedPassage } from '#/retrieval'
import { assemblePayload } from './assemble'

const passage = (chunkId: string, citation: string): CitedPassage => ({
  chunkId,
  citation,
  heading: 'Duties upon receipt of communications',
  text: `passage body for ${chunkId}`,
  rerankScore: 1,
  sourceUrl: `https://law.test/${chunkId}`,
})

const answered = (overrides: Partial<AgenticResult> = {}): AgenticResult => ({
  answer: {
    kind: 'answered',
    answer: 'Acknowledge within 15 days.',
    claims: [
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'passage body for c1',
        chunkId: 'c1',
      },
    ],
  },
  passages: [passage('c1', '10 CCR § 2695.5(e)(1)')],
  route: { complexity: 'cheap', signals: [] },
  iterations: 1,
  ...overrides,
})

describe('assemblePayload', () => {
  it('assembles the answered card: claims, passages (no rerankScore), route, question', () => {
    const out = assemblePayload('the question', answered(), acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    expect(out.question).toBe('the question')
    expect(out.answer).toBe('Acknowledge within 15 days.')
    expect(out.claims).toEqual([
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'passage body for c1',
        chunkId: 'c1',
      },
    ])
    expect(out.passages).toEqual([
      {
        chunkId: 'c1',
        citation: '10 CCR § 2695.5(e)(1)',
        heading: 'Duties upon receipt of communications',
        text: 'passage body for c1',
        sourceUrl: 'https://law.test/c1',
      },
    ])
    expect(out.route).toEqual({
      complexity: 'cheap',
      signals: [],
      iterations: 1,
    })
  })

  it('computes impact against the register (the seed maps 2695.5(e)(1) to ack-timeline)', () => {
    const out = assemblePayload('q', answered(), acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    expect(out.impact.map((r) => r.rowId)).toContain('ack-timeline')
  })

  it('dedupes repeated claim citations before matching', () => {
    const result = answered()
    if (result.answer.kind !== 'answered') throw new Error('fixture')
    result.answer.claims = [
      result.answer.claims[0],
      { ...result.answer.claims[0], text: 'Second claim, same citation.' },
    ]
    const out = assemblePayload('q', result, acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    const ack = out.impact.find((r) => r.rowId === 'ack-timeline')
    expect(ack?.matches).toHaveLength(1)
  })

  it('skips an unparseable claim citation instead of throwing', () => {
    const result = answered()
    if (result.answer.kind !== 'answered') throw new Error('fixture')
    result.answer.claims = [{ ...result.answer.claims[0], citation: 'garbage' }]
    const out = assemblePayload('q', result, acmeRegister)
    if (out.kind !== 'answered') throw new Error('expected answered')
    expect(out.impact).toEqual([])
  })

  it('assembles the refused card with reason, detail, and route', () => {
    const refused: AgenticResult = {
      answer: { kind: 'refused', reason: 'no_verified_claims', detail: 'd' },
      passages: [],
      route: { complexity: 'complex', signals: ['comparison'] },
      iterations: 2,
    }
    const out = assemblePayload('q', refused, acmeRegister)
    expect(out).toEqual({
      kind: 'refused',
      question: 'q',
      reason: 'no_verified_claims',
      detail: 'd',
      route: { complexity: 'complex', signals: ['comparison'], iterations: 2 },
    })
  })
})
```

Run: `pnpm vitest run src/workbench/assemble.test.ts` — Expected: FAIL (module missing).

- [ ] **Step 2: Implement**

`src/workbench/assemble.ts`:

```ts
// src/workbench/assemble.ts
import { parseCitation } from '#/shared'
import type { CitationPath } from '#/shared'
import type { ComplianceRegister } from '#/artifact'
import type { AgenticResult } from '#/retrieval'
import { matchImpact } from './impact'
import type { AnswerCardPayload, CardPassage } from './types'

/** Claim citations, deduped and structurally parsed. An unparseable citation is
 *  skipped (defensive — verified citations round-trip formatCitation by
 *  construction): it costs only its impact rows, never the card. */
function claimCitationPaths(claims: { citation: string }[]): CitationPath[] {
  const seen = new Set<string>()
  const paths: CitationPath[] = []
  for (const c of claims) {
    if (seen.has(c.citation)) continue
    seen.add(c.citation)
    try {
      paths.push(parseCitation(c.citation))
    } catch {
      // skip — see doc comment
    }
  }
  return paths
}

/** AgenticResult → the card view-model (the generative-UI contract, D23).
 *  Claims and passages stay as parallel lists joined by chunkId at render time;
 *  the join is total by construction (verified claims derive chunkId from the
 *  passage set), and the UI degrades per-claim if it ever isn't. */
export function assemblePayload(
  question: string,
  result: AgenticResult,
  register: ComplianceRegister,
): AnswerCardPayload {
  const route = {
    complexity: result.route.complexity,
    signals: result.route.signals,
    iterations: result.iterations,
  }
  if (result.answer.kind === 'refused') {
    const { reason, detail } = result.answer
    return { kind: 'refused', question, reason, detail, route }
  }
  const passages: CardPassage[] = result.passages.map((p) => ({
    chunkId: p.chunkId,
    citation: p.citation,
    heading: p.heading,
    text: p.text,
    sourceUrl: p.sourceUrl,
  }))
  return {
    kind: 'answered',
    question,
    answer: result.answer.answer,
    claims: result.answer.claims.map(({ text, citation, quote, chunkId }) => ({
      text,
      citation,
      quote,
      chunkId,
    })),
    passages,
    impact: matchImpact(claimCitationPaths(result.answer.claims), register),
    route,
  }
}
```

Add to `src/workbench/index.ts`:

```ts
export { assemblePayload } from './assemble'
```

- [ ] **Step 3: Run tests**

Run: `pnpm vitest run src/workbench && pnpm run typecheck`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/workbench
git commit -m "feat(workbench): assemblePayload — AgenticResult + register -> AnswerCardPayload"
```

---

### Task 9: `FAKE_AI` var + `POST /api/answer`

**Files:**

- Modify: `wrangler.jsonc`
- Create: `src/routes/api/answer.ts`
- Modify (generated): `src/routeTree.gen.ts` (via `pnpm run generate-routes`)

No automated workerd test (consistent with the `/api/retrieve` probe; assembly is pure and already covered). The route is verified end-to-end in Task 15.

- [ ] **Step 1: Declare the var**

In `wrangler.jsonc`, after the `"ai"` entry:

```jsonc
  // FAKE_AI=1 (set it in .dev.vars) runs /api/answer on the deterministic fake
  // adapters — offline, no billing; pair with an EMBEDDER=fake-indexed store.
  // Deployed value stays "" (real binding adapters).
  "vars": { "FAKE_AI": "" },
```

Run: `pnpm run cf-types` — regenerates `worker-configuration.d.ts` with `FAKE_AI: string`.

- [ ] **Step 2: Implement the route**

`src/routes/api/answer.ts`:

```ts
import { createFileRoute } from '@tanstack/react-router'
import type { AiRunner } from '#/retrieval'

// The M2 product surface (D23): runs the gate-aware M1 pipeline in the Worker
// and returns the assembled AnswerCardPayload. Worker-only deps (cloudflare:workers,
// pg via #/retrieval) are dynamically imported INSIDE the handler — the proven
// /api/retrieve pattern: a top-level import that fails to evaluate in the bundled
// worker would kill the route before any try/catch could see it.

const MAX_QUESTION_CHARS = 500

/** Body must be { question: string } — manual check, no schema dep in the route tree. */
function readQuestion(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const q = (raw as { question?: unknown }).question
  if (typeof q !== 'string') return null
  const trimmed = q.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_CHARS) return null
  return trimmed
}

export const Route = createFileRoute('/api/answer')({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let raw: unknown
        try {
          raw = await request.json()
        } catch {
          return Response.json(
            { error: 'Body must be JSON: { "question": "..." }' },
            { status: 400 },
          )
        }
        const question = readQuestion(raw)
        if (question === null) {
          return Response.json(
            {
              error: `Pass a non-empty question (max ${MAX_QUESTION_CHARS} chars).`,
            },
            { status: 400 },
          )
        }

        try {
          const { env } = await import('cloudflare:workers')
          const {
            answerQuestion,
            BindingEmbedder,
            BindingGenerator,
            BindingLoopReasoner,
            BindingReranker,
            createPool,
            FakeEmbedder,
            FakeGenerator,
            FakeLoopReasoner,
            FakeReranker,
            generateAnswer,
            retrieve,
          } = await import('#/retrieval')
          const { assemblePayload } = await import('#/workbench')
          const { acmeRegister } = await import('#/artifact')

          // The generated Ai type's run() is generic over the model catalog;
          // AiRunner is the domain's structural seam over the same function.
          const ai = env.AI as unknown as AiRunner
          const fake = env.FAKE_AI === '1'
          const embedder = fake ? new FakeEmbedder() : new BindingEmbedder(ai)
          const reranker = fake ? new FakeReranker() : new BindingReranker(ai)
          const generator = fake
            ? new FakeGenerator()
            : new BindingGenerator(ai)
          const reasoner = fake
            ? new FakeLoopReasoner()
            : new BindingLoopReasoner(ai)

          const pool = createPool(env.HYPERDRIVE.connectionString)
          try {
            const result = await answerQuestion(question, {
              retrieve: (q) => retrieve(pool, { embedder, reranker }, q),
              generate: (q, hits) => generateAnswer(q, hits, { generator }),
              reasoner,
            })
            return Response.json(
              assemblePayload(question, result, acmeRegister),
            )
          } finally {
            await pool.end()
          }
        } catch (err) {
          // Product surface: log the real error for `wrangler tail`, return a
          // safe generic message — no stack traces, adapter URLs, or creds.
          console.error('POST /api/answer failed:', err)
          return Response.json(
            { error: 'Answering failed. Please try again.' },
            { status: 500 },
          )
        }
      },
    },
  },
})
```

- [ ] **Step 3: Regenerate the route tree and gate**

Run: `pnpm run generate-routes && pnpm run typecheck && pnpm run lint`
Expected: PASS; `src/routeTree.gen.ts` now includes `/api/answer`.

- [ ] **Step 4: Commit**

```bash
git add wrangler.jsonc src/routes/api/answer.ts src/routeTree.gen.ts
git commit -m "feat(workbench): POST /api/answer — gate-aware pipeline in-Worker, card payload out"
```

---

### Task 10: shadcn components + vitest jsdom/component-test support

**Files:**

- Create (via CLI): `src/components/ui/card.tsx`, `badge.tsx`, `collapsible.tsx`, `input.tsx`, `skeleton.tsx`, `alert.tsx`
- Modify: `vitest.config.ts`

- [ ] **Step 1: Add the shadcn components**

Run: `pnpm dlx shadcn@latest add card badge collapsible input skeleton alert --yes`
Expected: the six files appear under `src/components/ui/` (aliases from `components.json` route them there; imports use `#/lib/utils`).

Then: `pnpm run format` (the CLI's output won't match oxfmt).

- [ ] **Step 2: Extend vitest to component tests**

In `vitest.config.ts`, change the include pattern:

```ts
    include: ['src/**/*.test.{ts,tsx}'],
```

(Environment stays `node`; each component test file opts into jsdom with a `// @vitest-environment jsdom` pragma — unit tests keep the faster node env.)

- [ ] **Step 3: Gate**

Run: `pnpm check`
Expected: PASS (no `.test.tsx` files exist yet; the six new UI files lint/format clean).

- [ ] **Step 4: Commit**

```bash
git add src/components/ui vitest.config.ts
git commit -m "chore(ui): shadcn card/badge/collapsible/input/skeleton/alert + vitest tsx include"
```

---

### Task 11: RouteBadge + RefusalCard + ImpactPanel

**Files:**

- Create: `src/components/workbench/route-badge.tsx`
- Create: `src/components/workbench/refusal-card.tsx`, Test: `src/components/workbench/refusal-card.test.tsx`
- Create: `src/components/workbench/impact-panel.tsx`, Test: `src/components/workbench/impact-panel.test.tsx`

- [ ] **Step 1: Write the failing tests**

`src/components/workbench/refusal-card.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { RefusalCard } from './refusal-card'
import type { AnswerCardPayload } from '#/workbench'

afterEach(cleanup)

type Refused = Extract<AnswerCardPayload, { kind: 'refused' }>

const refused = (reason: Refused['reason'], detail?: string): Refused => ({
  kind: 'refused',
  question: 'q',
  reason,
  detail,
  route: { complexity: 'cheap', signals: [], iterations: 1 },
})

describe('RefusalCard', () => {
  it('renders per-reason copy', () => {
    render(<RefusalCard payload={refused('no_retrieval')} />)
    expect(
      screen.getByText('No passages were retrieved for this question.'),
    ).toBeDefined()
  })

  it('renders the detail and the route badge', () => {
    render(<RefusalCard payload={refused('model_refused', 'because')} />)
    expect(screen.getByText('because')).toBeDefined()
    expect(screen.getByText(/path: cheap/)).toBeDefined()
  })
})
```

`src/components/workbench/impact-panel.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { ImpactPanel } from './impact-panel'
import type { ImpactRow } from '#/workbench'

afterEach(cleanup)

const rows: ImpactRow[] = [
  {
    rowId: 'ack-timeline',
    clauseRef: '§1.2 Claim acknowledgement',
    clauseText: 'We acknowledge receipt within 20 calendar days.',
    status: 'conflict',
    matches: [
      {
        claimCitation: '10 CCR § 2695.5(e)(1)',
        controllingCitation: '10 CCR § 2695.5(e)(1)',
        precision: 'exact',
      },
    ],
  },
  {
    rowId: 'comms',
    clauseRef: '§1.4 Communication response',
    clauseText: 'We respond within 15 calendar days.',
    status: 'conforms',
    matches: [
      {
        claimCitation: '10 CCR § 2695.5',
        controllingCitation: '10 CCR § 2695.5(e)(2)',
        precision: 'claim-broader',
      },
    ],
  },
]

describe('ImpactPanel', () => {
  it('renders an explicit empty state', () => {
    render(<ImpactPanel impact={[]} />)
    expect(
      screen.getByText('No register clauses are mapped to the cited sections.'),
    ).toBeDefined()
  })

  it('renders clause, status badge, and match lines', () => {
    render(<ImpactPanel impact={rows} />)
    expect(screen.getByText('§1.2 Claim acknowledgement')).toBeDefined()
    expect(screen.getByText('Conflict')).toBeDefined()
    expect(screen.getByText('Conforms')).toBeDefined()
    expect(screen.getByText(/10 CCR § 2695\.5\(e\)\(1\).*exact/)).toBeDefined()
    expect(screen.getByText(/cited law is broader/)).toBeDefined()
  })
})
```

Run: `pnpm vitest run src/components/workbench` — Expected: FAIL (modules missing).

- [ ] **Step 2: Implement RouteBadge**

`src/components/workbench/route-badge.tsx`:

```tsx
import { Badge } from '#/components/ui/badge'
import type { CardRoute } from '#/workbench'

/** The route provenance chip: which gate path answered, why, in how many
 *  retrieve rounds — the demo's cost-story surface (D3). */
export function RouteBadge({ route }: { route: CardRoute }) {
  const rounds = `${route.iterations} ${route.iterations === 1 ? 'round' : 'rounds'}`
  const signals =
    route.signals.length > 0 ? ` · ${route.signals.join(', ')}` : ''
  return (
    <Badge variant="outline" className="shrink-0 font-normal">
      path: {route.complexity}
      {signals} · {rounds}
    </Badge>
  )
}
```

- [ ] **Step 3: Implement RefusalCard**

`src/components/workbench/refusal-card.tsx`:

```tsx
import { ShieldQuestion } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { RouteBadge } from './route-badge'
import type { AnswerCardPayload } from '#/workbench'

type RefusedPayload = Extract<AnswerCardPayload, { kind: 'refused' }>

const REASON_COPY: Record<RefusedPayload['reason'], string> = {
  no_retrieval: 'No passages were retrieved for this question.',
  below_relevance_floor:
    'Nothing retrieved was relevant enough to answer safely.',
  model_refused: 'The retrieved law does not answer this question.',
  no_verified_claims:
    'No claim could be verified against the retrieved passages.',
}

/** A refusal is centerpiece behavior, not an error: rendered first-class,
 *  neutral tone, with the same route provenance an answer gets. */
export function RefusalCard({ payload }: { payload: RefusedPayload }) {
  return (
    <Alert>
      <ShieldQuestion className="size-4" aria-hidden />
      <AlertTitle className="flex items-center justify-between gap-2">
        No grounded answer
        <RouteBadge route={payload.route} />
      </AlertTitle>
      <AlertDescription className="space-y-1">
        <p>{REASON_COPY[payload.reason]}</p>
        {payload.detail ? (
          <p className="text-muted-foreground">{payload.detail}</p>
        ) : null}
        <p className="text-muted-foreground">
          The copilot refuses rather than guessing when retrieval doesn&apos;t
          support an answer.
        </p>
      </AlertDescription>
    </Alert>
  )
}
```

- [ ] **Step 4: Implement ImpactPanel**

`src/components/workbench/impact-panel.tsx`:

```tsx
import { Badge } from '#/components/ui/badge'
import type { ConformanceStatus, ImpactRow } from '#/workbench'

const STATUS_LABEL: Record<ConformanceStatus, string> = {
  conflict: 'Conflict',
  conforms: 'Conforms',
  not_assessed: 'Not assessed',
}

const STATUS_CLASS: Record<ConformanceStatus, string> = {
  conflict: 'border-destructive/40 bg-destructive/10 text-destructive',
  conforms:
    'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400',
  not_assessed: 'border-border bg-muted text-muted-foreground',
}

const PRECISION_LABEL: Record<
  ImpactRow['matches'][number]['precision'],
  string
> = {
  exact: 'exact',
  'claim-narrower': 'cited law is narrower',
  'claim-broader': 'cited law is broader',
}

/** Which SOP clauses the answer's cited law touches; rows arrive pre-sorted
 *  (conflicts first) from matchImpact. */
export function ImpactPanel({ impact }: { impact: ImpactRow[] }) {
  if (impact.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No register clauses are mapped to the cited sections.
      </p>
    )
  }
  return (
    <ul className="space-y-3">
      {impact.map((row) => (
        <li key={row.rowId} className="rounded-md border p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{row.clauseRef}</span>
            <Badge variant="outline" className={STATUS_CLASS[row.status]}>
              {STATUS_LABEL[row.status]}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            &ldquo;{row.clauseText}&rdquo;
          </p>
          <ul className="mt-2 space-y-0.5">
            {row.matches.map((m, i) => (
              <li key={i} className="text-xs text-muted-foreground">
                matched: {m.claimCitation} ↔ {m.controllingCitation} (
                {PRECISION_LABEL[m.precision]})
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  )
}
```

- [ ] **Step 5: Run tests**

Run: `pnpm vitest run src/components/workbench && pnpm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/workbench
git commit -m "feat(workbench-ui): RouteBadge, RefusalCard, ImpactPanel (first component tests)"
```

---

### Task 12: ClaimItem + AnswerCard

**Files:**

- Create: `src/components/workbench/claim-item.tsx`, Test: `src/components/workbench/claim-item.test.tsx`
- Create: `src/components/workbench/answer-card.tsx`, Test: `src/components/workbench/answer-card.test.tsx`

- [ ] **Step 1: Write the failing ClaimItem tests**

`src/components/workbench/claim-item.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ClaimItem } from './claim-item'
import type { CardClaim, CardPassage } from '#/workbench'

afterEach(cleanup)

const claim: CardClaim = {
  text: 'The insurer must acknowledge within 15 days.',
  citation: '10 CCR § 2695.5(e)(1)',
  quote: 'acknowledge notice of claim within fifteen days',
  chunkId: 'c1',
}

const passage: CardPassage = {
  chunkId: 'c1',
  citation: '10 CCR § 2695.5(e)(1)',
  heading: 'Duties upon receipt of communications',
  text: 'Upon receiving notice of claim, every insurer shall acknowledge notice of claim within fifteen days.',
  sourceUrl: 'https://law.test/c1',
}

describe('ClaimItem', () => {
  it('expands to the passage with the quote marked and a source link', () => {
    render(<ClaimItem claim={claim} passage={passage} />)
    fireEvent.click(screen.getByRole('button'))
    // the <mark> contains exactly the quote
    expect(
      screen.getByText('acknowledge notice of claim within fifteen days'),
    ).toBeDefined()
    expect(
      screen.getByText('Duties upon receipt of communications'),
    ).toBeDefined()
    expect(
      screen.getByRole('link', { name: /official text/i }).getAttribute('href'),
    ).toBe('https://law.test/c1')
  })

  it('degrades visibly when the quote is not in the passage', () => {
    render(
      <ClaimItem
        claim={{ ...claim, quote: 'text that is not present' }}
        passage={passage}
      />,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText(/Cited quote:/)).toBeDefined()
  })

  it('renders without a collapsible when the passage is missing', () => {
    render(<ClaimItem claim={claim} passage={undefined} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(claim.text)).toBeDefined()
    expect(screen.getByText(claim.citation)).toBeDefined()
  })
})
```

Run: `pnpm vitest run src/components/workbench/claim-item.test.tsx` — Expected: FAIL (module missing).

- [ ] **Step 2: Implement ClaimItem**

`src/components/workbench/claim-item.tsx`:

```tsx
import { ChevronRight, ExternalLink } from 'lucide-react'
import { Badge } from '#/components/ui/badge'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#/components/ui/collapsible'
import type { CardClaim, CardPassage } from '#/workbench'

/** The verified quote is a verbatim substring of the passage body (the verifier
 *  snaps it to the exact source span), so plain indexOf is exact. Degrade
 *  visibly if it ever isn't: unhighlighted passage + the quote beneath. */
function PassageWithQuote({ text, quote }: { text: string; quote: string }) {
  const idx = text.indexOf(quote)
  if (idx === -1) {
    return (
      <div className="space-y-2">
        <p className="text-sm whitespace-pre-wrap">{text}</p>
        <p className="text-sm italic">Cited quote: &ldquo;{quote}&rdquo;</p>
      </div>
    )
  }
  return (
    <p className="text-sm whitespace-pre-wrap">
      {text.slice(0, idx)}
      <mark className="rounded-sm bg-amber-200/70 px-0.5 dark:bg-amber-400/30">
        {quote}
      </mark>
      {text.slice(idx + quote.length)}
    </p>
  )
}

/** One verified claim; expands to its cited passage + official source link.
 *  `passage` can be undefined only if a claim's chunkId is missing from the
 *  evidence set (shouldn't happen by construction) — never drop the claim. */
export function ClaimItem({
  claim,
  passage,
}: {
  claim: CardClaim
  passage: CardPassage | undefined
}) {
  if (!passage) {
    return (
      <div className="flex items-start justify-between gap-2 rounded-md border p-3">
        <span className="text-sm">{claim.text}</span>
        <Badge variant="secondary" className="shrink-0">
          {claim.citation}
        </Badge>
      </div>
    )
  }
  return (
    <Collapsible className="rounded-md border">
      <CollapsibleTrigger className="group flex w-full items-start justify-between gap-2 p-3 text-left">
        <span className="flex items-start gap-2 text-sm">
          <ChevronRight
            className="mt-0.5 size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90"
            aria-hidden
          />
          {claim.text}
        </span>
        <Badge variant="secondary" className="shrink-0">
          {claim.citation}
        </Badge>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 border-t p-3">
        {passage.heading ? (
          <p className="text-xs font-medium text-muted-foreground">
            {passage.heading}
          </p>
        ) : null}
        <PassageWithQuote text={passage.text} quote={claim.quote} />
        <a
          href={passage.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
        >
          official text <ExternalLink className="size-3" aria-hidden />
        </a>
      </CollapsibleContent>
    </Collapsible>
  )
}
```

Run: `pnpm vitest run src/components/workbench/claim-item.test.tsx` — Expected: PASS.

- [ ] **Step 3: Write the failing AnswerCard test**

`src/components/workbench/answer-card.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { AnswerCard } from './answer-card'
import type { AnswerCardPayload } from '#/workbench'

afterEach(cleanup)

const payload: Extract<AnswerCardPayload, { kind: 'answered' }> = {
  kind: 'answered',
  question: 'How fast must we acknowledge?',
  answer: 'Acknowledge within 15 days.',
  claims: [
    {
      text: 'Acknowledge within 15 days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'fifteen days',
      chunkId: 'c1',
    },
  ],
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'acknowledge within fifteen days',
      sourceUrl: 'https://law.test/c1',
    },
  ],
  impact: [],
  route: { complexity: 'complex', signals: ['comparison'], iterations: 2 },
}

describe('AnswerCard', () => {
  it('renders question, answer, claims, route badge, and impact empty state', () => {
    render(<AnswerCard payload={payload} />)
    expect(screen.getByText(/How fast must we acknowledge\?/)).toBeDefined()
    expect(
      screen.getByText('Acknowledge within 15 days.', { selector: 'p' }),
    ).toBeDefined()
    expect(screen.getByText('10 CCR § 2695.5(e)(1)')).toBeDefined()
    expect(
      screen.getByText(/path: complex · comparison · 2 rounds/),
    ).toBeDefined()
    expect(
      screen.getByText('No register clauses are mapped to the cited sections.'),
    ).toBeDefined()
  })
})
```

Run: `pnpm vitest run src/components/workbench/answer-card.test.tsx` — Expected: FAIL (module missing).

- [ ] **Step 4: Implement AnswerCard**

`src/components/workbench/answer-card.tsx`:

```tsx
import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { ClaimItem } from './claim-item'
import { ImpactPanel } from './impact-panel'
import { RouteBadge } from './route-badge'
import type { AnswerCardPayload } from '#/workbench'

type AnsweredPayload = Extract<AnswerCardPayload, { kind: 'answered' }>

/** The generative-UI answer card: grounded answer, verified claims (each
 *  expandable to its cited passage + source link), and the impact view. Purely
 *  presentational — the payload is assembled server-side (D23). */
export function AnswerCard({ payload }: { payload: AnsweredPayload }) {
  const passageById = new Map(payload.passages.map((p) => [p.chunkId, p]))
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-start justify-between gap-2 text-base">
          <span>&ldquo;{payload.question}&rdquo;</span>
          <RouteBadge route={payload.route} />
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-sm leading-relaxed">{payload.answer}</p>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Claims</h3>
          {payload.claims.map((claim, i) => (
            <ClaimItem
              key={`${claim.chunkId}-${i}`}
              claim={claim}
              passage={passageById.get(claim.chunkId)}
            />
          ))}
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">
            Impact — affected SOP clauses
          </h3>
          <ImpactPanel impact={payload.impact} />
        </section>
      </CardContent>
    </Card>
  )
}
```

- [ ] **Step 5: Run tests**

Run: `pnpm vitest run src/components/workbench && pnpm run typecheck`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/workbench
git commit -m "feat(workbench-ui): ClaimItem (quote-in-passage + source link) + AnswerCard"
```

---

### Task 13: QuestionForm + WorkbenchPage + replace the index route

**Files:**

- Create: `src/components/workbench/question-form.tsx`
- Create: `src/components/workbench/workbench-page.tsx`, Test: `src/components/workbench/workbench-page.test.tsx`
- Modify: `src/routes/index.tsx` (full replacement)

- [ ] **Step 1: Implement QuestionForm**

`src/components/workbench/question-form.tsx`:

```tsx
import { useState } from 'react'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'

/** Sample chips from the fixture domain; the second trips the complex route
 *  (two section tokens + "compare") so the route badge demos both paths. */
const SAMPLES = [
  'Within how many calendar days must an insurer acknowledge notice of a claim?',
  'Compare the acknowledgement deadline in 2695.5 with the decision deadline in 2695.7.',
]

export function QuestionForm({
  onAsk,
  pending,
}: {
  onAsk: (question: string) => void
  pending: boolean
}) {
  const [question, setQuestion] = useState('')
  const ask = (q: string) => {
    const trimmed = q.trim()
    if (trimmed.length === 0 || pending) return
    onAsk(trimmed)
  }
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          ask(question)
        }}
      >
        <Input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about California claims-handling law…"
          maxLength={500}
          aria-label="Question"
        />
        <Button
          type="submit"
          disabled={pending || question.trim().length === 0}
        >
          Ask
        </Button>
      </form>
      <div className="flex flex-wrap gap-2">
        {SAMPLES.map((s) => (
          <Button
            key={s}
            type="button"
            variant="outline"
            size="xs"
            disabled={pending}
            className="max-w-full whitespace-normal text-left"
            onClick={() => {
              setQuestion(s)
              ask(s)
            }}
          >
            {s}
          </Button>
        ))}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Write the failing page tests**

`src/components/workbench/workbench-page.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { WorkbenchPage } from './workbench-page'
import type { AnswerCardPayload } from '#/workbench'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const answeredPayload: AnswerCardPayload = {
  kind: 'answered',
  question: 'deadline?',
  answer: '15 days to acknowledge.',
  claims: [],
  passages: [],
  impact: [],
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkbenchPage />
    </QueryClientProvider>,
  )

const askQuestion = (q: string) => {
  fireEvent.change(screen.getByLabelText('Question'), { target: { value: q } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
}

describe('WorkbenchPage', () => {
  it('posts the question and renders the answer card', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(answeredPayload))
    vi.stubGlobal('fetch', fetchMock)
    renderPage()
    askQuestion('deadline?')
    expect(await screen.findByText('15 days to acknowledge.')).toBeDefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/answer',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('renders a refusal card for a refused payload', async () => {
    const refused: AnswerCardPayload = {
      kind: 'refused',
      question: 'q',
      reason: 'no_retrieval',
      route: { complexity: 'cheap', signals: [], iterations: 1 },
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(refused)))
    renderPage()
    askQuestion('unanswerable?')
    expect(await screen.findByText('No grounded answer')).toBeDefined()
  })

  it('surfaces the server error message with a retry that re-posts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'Answering failed.' }, 500))
      .mockResolvedValueOnce(jsonResponse(answeredPayload))
    vi.stubGlobal('fetch', fetchMock)
    renderPage()
    askQuestion('deadline?')
    expect(await screen.findByText('Answering failed.')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('15 days to acknowledge.')).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})
```

Run: `pnpm vitest run src/components/workbench/workbench-page.test.tsx` — Expected: FAIL (module missing).

- [ ] **Step 3: Implement WorkbenchPage**

`src/components/workbench/workbench-page.tsx`:

```tsx
import { useMutation } from '@tanstack/react-query'
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Button } from '#/components/ui/button'
import { Card, CardContent } from '#/components/ui/card'
import { Skeleton } from '#/components/ui/skeleton'
import { AnswerCard } from './answer-card'
import { QuestionForm } from './question-form'
import { RefusalCard } from './refusal-card'
import type { AnswerCardPayload } from '#/workbench'

async function postQuestion(question: string): Promise<AnswerCardPayload> {
  const res = await fetch('/api/answer', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ question }),
  })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string
    } | null
    throw new Error(body?.error ?? `Request failed (${res.status})`)
  }
  return (await res.json()) as AnswerCardPayload
}

/** The M2 review-workbench ask surface: question in, one non-streamed card out
 *  (streaming is M3, D17). Renders the four states: idle / loading / card
 *  (answered or refused) / retryable error. */
export function WorkbenchPage() {
  const ask = useMutation({ mutationFn: postQuestion })
  return (
    <main className="mx-auto flex min-h-svh max-w-3xl flex-col gap-6 p-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">
          Insurance Compliance Copilot
        </h1>
        <p className="text-sm text-muted-foreground">
          Ask about California claims-handling law — answers are grounded in
          cited statute and regulation passages, or refused when the retrieved
          law doesn&apos;t support one.
        </p>
      </header>
      <QuestionForm onAsk={(q) => ask.mutate(q)} pending={ask.isPending} />
      {ask.isPending ? (
        <Card aria-busy="true">
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Consulting the regulations…
            </p>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-24 w-full" />
          </CardContent>
        </Card>
      ) : null}
      {ask.isError ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" aria-hidden />
          <AlertTitle>Something went wrong</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{ask.error.message}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                ask.variables !== undefined && ask.mutate(ask.variables)
              }
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {ask.isSuccess ? (
        ask.data.kind === 'answered' ? (
          <AnswerCard payload={ask.data} />
        ) : (
          <RefusalCard payload={ask.data} />
        )
      ) : null}
    </main>
  )
}
```

Run: `pnpm vitest run src/components/workbench/workbench-page.test.tsx` — Expected: PASS.

- [ ] **Step 4: Replace the index route**

`src/routes/index.tsx` — full new content:

```tsx
import { createFileRoute } from '@tanstack/react-router'
import { WorkbenchPage } from '#/components/workbench/workbench-page'

export const Route = createFileRoute('/')({ component: WorkbenchPage })
```

- [ ] **Step 5: Full gate**

Run: `pnpm check`
Expected: PASS (typecheck + lint + format + all unit/component tests; e2e tests need the Colima docker socket).

- [ ] **Step 6: Commit**

```bash
git add src/components/workbench src/routes/index.tsx
git commit -m "feat(workbench-ui): QuestionForm + WorkbenchPage; workbench replaces the scaffold index"
```

---

### Task 14: Docs — D23, README, CLAUDE.md

**Files:**

- Modify: `DECISIONS.md` (append D23)
- Modify: `README.md` (roadmap checkbox + local-development section)
- Modify: `CLAUDE.md` (status, commands, layout)

- [ ] **Step 1: Append D23 to DECISIONS.md**

Append after D22, matching the existing entry style:

```markdown
## D23 — M2 answer-card surface: thick server view-model + env.AI binding adapters · DECIDED · 2026-06-11

**Decision.** The M2 answer card ("cited passage + source links + impact view") renders a **server-assembled view-model**, not client-joined pipeline internals:

- **`AnswerCardPayload` is the generative-UI contract.** `POST /api/answer` runs the gate-aware M1 pipeline in-Worker and assembles claims joined to their evidence passages (full text + official `sourceUrl`), impact rows, and route metadata (`path`, signals, iterations) into one typed payload; components are purely presentational. In M3 the streaming agent emits this same shape as a tool-call result — a transport swap, zero component rework. The MCP slice reuses the same assembly.
- **In-Worker inference goes through `env.AI` _binding_ adapters** (`BindingEmbedder`/`BindingReranker`/`BindingGenerator`/`BindingLoopReasoner`) behind a minimal structural `AiRunner` seam — co-located per D11, no account-wide API token as a deploy secret. Prompts, JSON schemas, and parsers are single-sourced with the REST `WorkersAi*` classes, which remain the CLI path. `FAKE_AI=1` (`.dev.vars`) swaps in the deterministic fakes for offline dev.
- **Impact view = bidirectional citation-prefix matching** (claim citations ↔ register rows' `controllingCitations`; precision `exact` / `claim-narrower` / `claim-broader`), computed server-side over the committed seed register, conflict rows first. Register persistence stays deferred to the first write (the HITL-diff slice), per the slice-1 design.
- **Two additive M1 extensions:** `CitedPassage.sourceUrl` and `AgenticResult.passages` — the exact evidence set the generator saw, which the card renders and M3 faithfulness evals must score against (never a re-retrieval).
- **Non-streamed render is accepted for M2.** The complex path's seconds-long latency is surfaced honestly in the loading state; it is exactly what the M3 TanStack AI streaming surface (D17) improves.

**Rejected.** Thin-server/client-join (matching logic would ship to the browser and be duplicated by the MCP slice); `createServerFn` RPC (the file-route handler is the repo's proven Worker pattern, and a plain HTTP route is curl-able and MCP-shareable); register persistence now (rework risk — the diff/audit slices own the write schema).
```

- [ ] **Step 2: Update README.md**

1. Roadmap: tick the slice checkbox:

```markdown
- [x] Generative-UI answer cards (cited passage + source links + impact view)
```

2. In **Local development**, after the `answer:query` paragraph, add:

```markdown
The workbench page at `/` is the M2 answer-card surface: ask a question, get a rendered card — the grounded answer, each verified claim expandable to its cited passage with the quote marked and a link to the official source text, an **impact view** of which register clauses the cited law touches, and the route badge (`path: cheap|complex`). It calls `POST /api/answer`, which runs the same gate-aware pipeline in the Worker over `env.AI` **binding** adapters and assembles the card payload server-side. Set `FAKE_AI=1` in `.dev.vars` to run it offline on the deterministic fake adapters (pair with an `EMBEDDER=fake`-indexed store); refusals render as a first-class card, not an error.
```

3. Update the status line at the top of Local development ("M1 is underway…") to reflect that M2's first two slices (artifact schema, answer cards) have landed.

- [ ] **Step 3: Update CLAUDE.md**

1. **Status paragraph:** note that M2's answer-card slice has landed: the workbench page at `/` + `POST /api/answer` (env.AI binding adapters, `FAKE_AI=1` offline dev var), `src/workbench` (payload assembly + impact matching), `src/components/workbench` (first component tests). M2's next slice is the HITL diff surface.
2. **Layout section:** add `src/workbench` to the domain-folder list and `src/components/workbench` beside `src/components/ui`.
3. **Commands:** in the `pnpm dev` entry, mention `FAKE_AI=1` in `.dev.vars` for the offline answer route.

- [ ] **Step 4: Verify docs build clean and commit**

Run: `pnpm run format && pnpm check`
Expected: PASS.

```bash
git add DECISIONS.md README.md CLAUDE.md
git commit -m "docs: D23 (answer-card view-model + binding adapters), README + CLAUDE.md for the M2 slice"
```

---

### Task 15: Manual end-to-end verification (offline, FAKE_AI)

No code changes — this validates the slice before the PR. Requires Colima running (`colima status`).

- [ ] **Step 1: Bring up a local pgvector and index the corpus with the fake embedder**

```bash
docker run -d --name icc-pgvector -p 5432:5432 -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg17
sleep 3
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm run db:migrate
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres EMBEDDER=fake pnpm run index:corpus
```

(Skip the `docker run` if a local Postgres with pgvector is already up on :5432.)

- [ ] **Step 2: Point dev at the fakes**

```bash
grep -q '^\.dev\.vars$' .gitignore || echo 'CHECK: add .dev.vars to .gitignore before continuing'
printf 'FAKE_AI=1\n' > .dev.vars
```

- [ ] **Step 3: Exercise the route**

```bash
pnpm dev &
sleep 8
curl -s -X POST http://localhost:3000/api/answer \
  -H 'content-type: application/json' \
  -d '{"question":"Within how many calendar days must an insurer acknowledge notice of a claim?"}'
```

Expected: a JSON `AnswerCardPayload`. With the fakes, `kind` is `"answered"` with one claim quoting the top passage's opening words and a **real** citation (the fake generator copies the passage's citation) — so if retrieval surfaces a §2695.5 chunk, `impact` contains real register matches. `route.complexity` is `"cheap"`.

Also verify the error paths:

```bash
curl -s -X POST http://localhost:3000/api/answer -H 'content-type: application/json' -d '{}'          # → 400
curl -s -X POST http://localhost:3000/api/answer -H 'content-type: application/json' -d 'not json'    # → 400
```

- [ ] **Step 4: Verify in the browser**

Open `http://localhost:3000`: ask via a sample chip → loading skeleton → answer card with claims (expand one: marked quote + source link) + impact panel + route badge. The second sample chip should show `path: complex` in the badge.

- [ ] **Step 5: Confirm the working tree is clean and the gate passes**

```bash
git status --short   # expect: empty (no .dev.vars, no stray files)
pnpm check
```

Stop the dev server. The slice is ready for `superpowers:finishing-a-development-branch` (PR onto `main` with the roadmap checkbox ticked).

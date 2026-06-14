# Pipeline Step-Event Streaming Surface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stream the answer pipeline's step events (route → retrieve → assess → generate → verify) over SSE to a live workbench timeline, then deliver the verified card whole — preserving the verify-then-emit trust model and adding no new dependencies.

**Architecture:** One domain service (`runAnswer`) grows an optional `onStep` emitter threaded into `answerQuestion` + `generateAnswer`; the existing JSON route and MCP are byte-for-byte unchanged (no emitter). A new `POST /api/answer/stream` route serves a fetch-native `ReadableStream` of typed SSE frames via a `runStreamRoute`/`sseResponse` HOF pair. The client consumes it with a `useAnswerStream` hook + an `<AssemblyTimeline>` component; `<AnswerCard>` is untouched.

**Tech Stack:** TanStack Start (React) on Cloudflare Workers · Vitest (+ jsdom for components) · `@opentelemetry/api` · Web Streams / SSE (no `@tanstack/ai`).

**Spec:** [docs/superpowers/specs/2026-06-13-tanstack-ai-streaming-surface-design.md](../specs/2026-06-13-tanstack-ai-streaming-surface-design.md)

**Conventions for every task:**

- Run a single test file with `pnpm test <path>` (Vitest filters by path).
- `pnpm run typecheck` = `tsc --noEmit`. The full gate is `pnpm check`.
- Commit messages: conventional commits, ending with the `Co-Authored-By` trailer the repo uses.
- Domain barrels only: import from `#/retrieval`, `#/shared`, `#/workbench`, `#/server`, `#/observability` — never a deep internal path across domains (D8 import-boundary lint).

---

## Task 1: `PipelineStep` events type + orchestrator emission

**Files:**

- Create: `src/retrieval/events.ts`
- Modify: `src/retrieval/index.ts` (barrel export)
- Modify: `src/retrieval/loop/orchestrate.ts` (add `onStep?` param + emits)
- Test: `src/retrieval/loop/orchestrate.events.test.ts`

- [ ] **Step 1: Create the events type module**

Create `src/retrieval/events.ts`:

```ts
// src/retrieval/events.ts
// User-facing pipeline progress events (the M3 streaming surface). A one-way
// PROJECTION of orchestration milestones that already exist as OTel spans —
// emitting a step never replaces a `withSpan(...)` (DECISIONS D28). Client-safe:
// a pure type module, imported `type`-only by #/workbench for the wire envelope.

/** One pipeline progress event. `generate` is a payload-less START marker (the
 *  long-pole LLM call begins); the meaningful finish numbers ride on `verify`,
 *  where `dropped` is the refuse-guard's trust signal. */
export type PipelineStep =
  | { type: 'route'; complexity: 'cheap' | 'complex'; signals: string[] }
  | { type: 'plan'; queries: number }
  | { type: 'retrieve'; round: number; found: number; total: number }
  | { type: 'assess'; sufficient: boolean; followups: number }
  | { type: 'generate' }
  | { type: 'verify'; kept: number; dropped: number }

/** The optional emitter threaded through the pipeline. Defaults to a no-op at
 *  every call site, so non-streaming consumers (JSON route, MCP) are untouched. */
export type StepEmitter = (step: PipelineStep) => void
```

- [ ] **Step 2: Export from the retrieval barrel**

In `src/retrieval/index.ts`, add after the loop exports (near line 96-97, by `answerQuestion`):

```ts
export type { PipelineStep, StepEmitter } from './events'
```

- [ ] **Step 3: Write the failing emission test**

Create `src/retrieval/loop/orchestrate.events.test.ts`:

```ts
// src/retrieval/loop/orchestrate.events.test.ts
import { describe, expect, it } from 'vitest'
import type { RetrievedChunk } from '../store/types'
import type { FusedHit } from '../retrieve/rrf'
import type { GroundedAnswer } from '../generate/types'
import type { LoopReasoner } from './reasoner/types'
import type { PipelineStep } from '../events'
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
const genStub = async (): Promise<GroundedAnswer> => answered

describe('answerQuestion onStep emission', () => {
  it('cheap path: route then a single retrieve', async () => {
    const steps: PipelineStep[] = []
    await answerQuestion(
      'Within how many days must an insurer acknowledge a claim?',
      {
        retrieve: async () => [hit('a'), hit('b')],
        generate: genStub,
        reasoner: {
          id: 'x',
          async plan() {
            throw new Error('cheap path must not plan')
          },
          async assess() {
            throw new Error('cheap path must not assess')
          },
        } satisfies LoopReasoner,
      },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([
      { type: 'route', complexity: 'cheap', signals: [] },
      { type: 'retrieve', round: 1, found: 2, total: 2 },
    ])
  })

  it('complex path: route, plan, retrieve rounds, and an assess per round', async () => {
    const steps: PipelineStep[] = []
    let assessCalls = 0
    const reasoner: LoopReasoner = {
      id: 'x',
      async plan() {
        return { queries: ['q1', 'q2'] }
      },
      async assess() {
        assessCalls += 1
        // round 1 → insufficient with one follow-up; round 2 → sufficient.
        return assessCalls === 1
          ? { sufficient: false, followups: ['q3'] }
          : { sufficient: true, followups: [] }
      },
    }
    await answerQuestion(
      'Compare the deadline in 2695.5 with the decision deadline in 2695.7.',
      {
        retrieve: async (q) => [hit(`${q}-hit`)],
        generate: genStub,
        reasoner,
      },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([
      {
        type: 'route',
        complexity: 'complex',
        signals: ['multiple-sections', 'comparison'],
      },
      { type: 'plan', queries: 2 },
      { type: 'retrieve', round: 1, found: 2, total: 2 },
      { type: 'assess', sufficient: false, followups: 1 },
      { type: 'retrieve', round: 2, found: 1, total: 3 },
      { type: 'assess', sufficient: true, followups: 0 },
    ])
  })

  it('omitting onStep is a no-op (existing callers unchanged)', async () => {
    const out = await answerQuestion('acknowledge a claim deadline?', {
      retrieve: async () => [hit('a')],
      generate: genStub,
      reasoner: {
        id: 'x',
        async plan() {
          throw new Error('no')
        },
        async assess() {
          throw new Error('no')
        },
      } satisfies LoopReasoner,
    })
    expect(out.answer).toEqual(answered)
  })
})
```

- [ ] **Step 4: Run the test to verify it fails**

Run: `pnpm test src/retrieval/loop/orchestrate.events.test.ts`
Expected: FAIL — `answerQuestion` doesn't accept a 4th `onStep` arg / no emits.

- [ ] **Step 5: Add the `onStep` param + emits to the orchestrator**

In `src/retrieval/loop/orchestrate.ts`:

Add the import near the top (after the existing `import type { LoopReasoner }` line):

```ts
import type { StepEmitter } from '../events'
```

Change the signature and add emits. Replace the body from the `answerQuestion` declaration through the cheap-path return, and the complex-path round handling, as follows (full function shown):

```ts
export async function answerQuestion(
  query: string,
  deps: AgenticDeps,
  params?: Partial<LoopParams>,
  onStep?: StepEmitter,
): Promise<AgenticResult> {
  const p = { ...DEFAULT_LOOP_PARAMS, ...params }
  const route = await withSpan('classify_complexity', async (span) => {
    const r = classifyComplexity(query)
    span.setAttribute(RETRIEVAL.ROUTE, r.complexity)
    span.setAttribute(RETRIEVAL.SIGNALS, r.signals)
    return r
  })
  onStep?.({
    type: 'route',
    complexity: route.complexity,
    signals: route.signals,
  })

  if (route.complexity === 'cheap') {
    const hits = await deps.retrieve(query)
    onStep?.({
      type: 'retrieve',
      round: 1,
      found: hits.length,
      total: hits.length,
    })
    return {
      answer: await deps.generate(query, hits),
      passages: toCitedPassages(hits),
      route,
      iterations: 1,
    }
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
        accumulated.set(h.chunk.chunkId, h)
      }
    }
    return added
  }

  const plan = await deps.reasoner.plan(query)
  const planned = plan.queries.length > 0 ? plan.queries : [query]
  onStep?.({ type: 'plan', queries: planned.length })
  let round1Added = 0
  for (const hits of await Promise.all(planned.map((q) => deps.retrieve(q))))
    round1Added += absorb(hits)
  let iterations = 1
  onStep?.({
    type: 'retrieve',
    round: 1,
    found: round1Added,
    total: accumulated.size,
  })

  while (iterations < p.maxIterations) {
    const verdict = await deps.reasoner.assess(
      query,
      toCitedPassages(topHits(accumulated, p.contextCap)),
    )
    onStep?.({
      type: 'assess',
      sufficient: verdict.sufficient,
      followups: verdict.followups.length,
    })
    if (verdict.sufficient || verdict.followups.length === 0) break
    let added = 0
    for (const hits of await Promise.all(
      verdict.followups.map((q) => deps.retrieve(q)),
    ))
      added += absorb(hits)
    iterations += 1
    onStep?.({
      type: 'retrieve',
      round: iterations,
      found: added,
      total: accumulated.size,
    })
    if (added === 0) break
  }

  const finalHits = topHits(accumulated, p.contextCap)
  return {
    answer: await deps.generate(query, finalHits),
    passages: toCitedPassages(finalHits),
    route,
    iterations,
  }
}
```

Note: the only behavioral changes vs. the original are (a) the `onStep?` param, (b) the `round1Added`/`added` sums (previously `absorb(hits)` was called without summing on round 1), and (c) the emit calls. `onStep?.()` is always called _after_ the corresponding `withSpan`/computation — span stays the source of truth (D28).

- [ ] **Step 6: Run the test to verify it passes**

Run: `pnpm test src/retrieval/loop/orchestrate.events.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 7: Run the existing orchestrate tests for regression**

Run: `pnpm test src/retrieval/loop/orchestrate.test.ts`
Expected: PASS (the `onStep`-less callers are unaffected).

- [ ] **Step 8: Commit**

```bash
git add src/retrieval/events.ts src/retrieval/index.ts src/retrieval/loop/orchestrate.ts src/retrieval/loop/orchestrate.events.test.ts
git commit -m "$(cat <<'EOF'
feat(retrieval): emit pipeline step events from the agentic orchestrator

PipelineStep union + optional StepEmitter threaded through answerQuestion
(route/plan/retrieve/assess). No-op when omitted, so JSON + MCP callers are
unchanged. Emits sit after the existing span boundaries — spans stay the
observability source of truth (D28).

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 2: `generateAnswer` emission (`generate` + `verify`)

**Files:**

- Modify: `src/retrieval/generate/generate.ts` (add `onStep?` param + emits)
- Test: `src/retrieval/generate/generate.events.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/retrieval/generate/generate.events.test.ts`:

```ts
// src/retrieval/generate/generate.events.test.ts
import { describe, expect, it } from 'vitest'
import type { RetrievedChunk } from '../store/types'
import type { FusedHit } from '../retrieve/rrf'
import type { Generator, RawGeneration } from './types'
import type { PipelineStep } from '../events'
import { generateAnswer } from './generate'

function hit(chunkId: string, body: string): FusedHit {
  const chunk: RetrievedChunk = {
    chunkId,
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.5',
    subsectionPath: [],
    citation: `10 CCR § ${chunkId}`,
    heading: null,
    contextPrefix: '',
    body,
    charCount: body.length,
    source: {
      url: 'https://example.test',
      retrievedDate: '2026-06-09',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: '1',
    },
  }
  return { chunk, rank: 1, rerankScore: 0.9, rrfScore: 0.5, arms: ['dense'] }
}

const genWith = (raw: RawGeneration): Generator => ({
  id: 'fake',
  async generate() {
    return raw
  },
})

const PASSAGE_BODY =
  'An insurer must acknowledge notice of a claim within 15 calendar days.'

describe('generateAnswer onStep emission', () => {
  it('answered path: generate then verify with kept/dropped counts', async () => {
    const steps: PipelineStep[] = []
    const raw: RawGeneration = {
      refused: false,
      claims: [
        {
          text: 'Acknowledge within 15 days.',
          citation: '10 CCR § a',
          quote: 'acknowledge notice of a claim within 15 calendar days',
        },
        {
          text: 'Unsupported sentence.',
          citation: '10 CCR § a',
          quote: 'this phrase is absent from the passage entirely',
        },
      ],
    }
    await generateAnswer(
      'deadline?',
      [hit('a', PASSAGE_BODY)],
      { generator: genWith(raw) },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([
      { type: 'generate' },
      { type: 'verify', kept: 1, dropped: 1 },
    ])
  })

  it('model-instructed refusal: generate, NO verify', async () => {
    const steps: PipelineStep[] = []
    await generateAnswer(
      'deadline?',
      [hit('a', PASSAGE_BODY)],
      { generator: genWith({ refused: true, reason: 'cannot answer' }) },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([{ type: 'generate' }])
  })

  it('pre-gate refusal (no retrieval): NO generate, NO verify', async () => {
    const steps: PipelineStep[] = []
    await generateAnswer(
      'deadline?',
      [],
      { generator: genWith({ refused: true, reason: 'x' }) },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([])
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/retrieval/generate/generate.events.test.ts`
Expected: FAIL — `generateAnswer` has no `onStep` param.

- [ ] **Step 3: Add the `onStep` param + emits**

In `src/retrieval/generate/generate.ts`:

Add the import after the existing `import { withSpan } from '#/observability'` line:

```ts
import type { StepEmitter } from '../events'
```

Change the signature and insert two emits. Replace from the signature down to the verify block:

```ts
export async function generateAnswer(
  query: string,
  hits: FusedHit[],
  deps: GenerateDeps,
  params?: Partial<GenerateParams>,
  onStep?: StepEmitter,
): Promise<GroundedAnswer> {
  const p = { ...DEFAULT_GENERATE_PARAMS, ...params }

  // Layer 1 — pre-generation gate (no LLM spend). No `generate` emit here: the
  // model never ran, so "Generating…" would be false progress.
  if (hits.length === 0) return { kind: 'refused', reason: 'no_retrieval' }
  if (p.relevanceFloor !== undefined) {
    const topScore = Math.max(...hits.map((h) => h.rerankScore))
    if (!(topScore >= p.relevanceFloor)) {
      return { kind: 'refused', reason: 'below_relevance_floor' }
    }
  }

  const passages = toCitedPassages(hits.slice(0, p.contextTopN))
  // The long-pole LLM call begins now — emit the START marker so the UI can show
  // "Generating…" during the wait (the only step worth a live in-progress signal).
  onStep?.({ type: 'generate' })
  const raw = await deps.generator.generate({ query, passages })

  // Layer 2 — model-instructed refusal. The model ran (generate already emitted)
  // but produced no claims, so there is nothing to verify — no `verify` emit.
  if (raw.refused)
    return { kind: 'refused', reason: 'model_refused', detail: raw.reason }

  // Layer 3 — deterministic verification + drop-and-keep.
  const claims = await withSpan('verify_claims', async (span) => {
    const kept = verifyClaims(raw.claims, passages, p.minQuoteChars)
    span.setAttribute('verify.claims_in', raw.claims.length)
    span.setAttribute('verify.claims_kept', kept.length)
    span.setAttribute('verify.claims_dropped', raw.claims.length - kept.length)
    return kept
  })
  onStep?.({
    type: 'verify',
    kept: claims.length,
    dropped: raw.claims.length - claims.length,
  })
  if (claims.length === 0)
    return { kind: 'refused', reason: 'no_verified_claims' }

  return {
    kind: 'answered',
    answer: claims.map((c) => c.text).join(' '),
    claims,
  }
}
```

Note: `verify` fires on every path where the model returned claims — including the all-claims-dropped refusal (`verify{kept:0, dropped:N}` then a `no_verified_claims` refusal), which is the genuine, honest case. The model-refusal path correctly emits no `verify`.

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/retrieval/generate/generate.events.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Run the existing generate tests for regression**

Run: `pnpm test src/retrieval/generate/generate.test.ts`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/retrieval/generate/generate.ts src/retrieval/generate/generate.events.test.ts
git commit -m "$(cat <<'EOF'
feat(retrieval): emit generate/verify step events from generateAnswer

`generate` is a payload-less start marker emitted after the pre-gate (so it only
fires when the LLM actually runs); `verify{kept,dropped}` is emitted at the
verify_claims boundary. A model-instructed refusal emits generate with no verify
(nothing was verified); the all-claims-dropped refusal emits a genuine verify.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 3: SSE framing in `#/shared`

**Files:**

- Create: `src/shared/sse.ts`
- Modify: `src/shared/index.ts` (barrel export)
- Test: `src/shared/sse.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/shared/sse.test.ts`:

```ts
// src/shared/sse.test.ts
import { describe, expect, it } from 'vitest'
import { createSseDecoder, encodeSseFrame } from './sse'

describe('encodeSseFrame', () => {
  it('emits an event: line, a data: JSON line, and a blank-line terminator', () => {
    expect(
      encodeSseFrame('route', { type: 'route', complexity: 'cheap' }),
    ).toBe('event: route\ndata: {"type":"route","complexity":"cheap"}\n\n')
  })
})

describe('createSseDecoder', () => {
  it('round-trips a sequence of frames', () => {
    const decode = createSseDecoder()
    const wire =
      encodeSseFrame('route', { type: 'route' }) +
      encodeSseFrame('done', { type: 'done' })
    expect(decode(wire)).toEqual([
      { event: 'route', data: '{"type":"route"}' },
      { event: 'done', data: '{"type":"done"}' },
    ])
  })

  it('reassembles a frame split across two chunks', () => {
    const decode = createSseDecoder()
    const frame = encodeSseFrame('verify', {
      type: 'verify',
      kept: 4,
      dropped: 1,
    })
    const mid = Math.floor(frame.length / 2)
    expect(decode(frame.slice(0, mid))).toEqual([]) // incomplete — buffered
    expect(decode(frame.slice(mid))).toEqual([
      { event: 'verify', data: '{"type":"verify","kept":4,"dropped":1}' },
    ])
  })

  it('passes through a frame whose event name is unknown (forward compatibility)', () => {
    const decode = createSseDecoder()
    expect(
      decode(encodeSseFrame('rerank', { type: 'rerank', model: 'x' })),
    ).toEqual([{ event: 'rerank', data: '{"type":"rerank","model":"x"}' }])
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/shared/sse.test.ts`
Expected: FAIL — module `./sse` not found.

- [ ] **Step 3: Implement the framing**

Create `src/shared/sse.ts`:

```ts
// src/shared/sse.ts
// Dumb, generic Server-Sent-Events framing. Single-sourced so the server
// serializer and the client decoder can never disagree on the byte format (the
// same rationale as text-match.ts). Generic over the event name + an opaque JSON
// payload — it knows nothing about StreamEvent (that lives a layer up in
// #/workbench; #/shared must stay dependency-free and downhill of it).

/** Encode one SSE frame: `event: <name>\ndata: <json>\n\n`. */
export function encodeSseFrame(name: string, data: unknown): string {
  return `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`
}

/** A streaming decoder. Call the returned function with each text chunk; it
 *  buffers partial frames across chunk boundaries and returns the complete
 *  `{ event, data }` frames parsed so far (`data` is the raw JSON string — the
 *  caller JSON.parses + interprets it, and may ignore unknown event names). */
export function createSseDecoder(): (
  chunk: string,
) => Array<{ event: string; data: string }> {
  let buffer = ''
  return (chunk: string) => {
    buffer += chunk
    const frames: Array<{ event: string; data: string }> = []
    let sep = buffer.indexOf('\n\n')
    while (sep !== -1) {
      const block = buffer.slice(0, sep)
      buffer = buffer.slice(sep + 2)
      let event = 'message'
      let data = ''
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) event = line.slice(6).trim()
        else if (line.startsWith('data:')) data = line.slice(5).trim()
      }
      if (data !== '') frames.push({ event, data })
      sep = buffer.indexOf('\n\n')
    }
    return frames
  }
}
```

- [ ] **Step 4: Export from the shared barrel**

In `src/shared/index.ts`, add at the end:

```ts
export { encodeSseFrame, createSseDecoder } from './sse'
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm test src/shared/sse.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 6: Commit**

```bash
git add src/shared/sse.ts src/shared/index.ts src/shared/sse.test.ts
git commit -m "$(cat <<'EOF'
feat(shared): dumb generic SSE framing (encode + streaming decoder)

Single-sourced byte format for the streaming surface — server serializes,
client decodes, neither can drift. Generic over event name + opaque JSON, so
#/shared stays dependency-free; handles frames split across chunk boundaries.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 4: `StreamEvent` wire envelope in `#/workbench`

**Files:**

- Modify: `src/workbench/types.ts` (add `StreamEvent`)
- Modify: `src/workbench/index.ts` (export the type)

This task is types-only — no runtime test. Verified by `pnpm run typecheck` and consumed by Tasks 5–6.

- [ ] **Step 1: Add the `StreamEvent` type**

In `src/workbench/types.ts`, add the import at the top (after the existing `import type { RefusalReason } from '#/retrieval'` line, merge into it):

```ts
import type { PipelineStep, RefusalReason } from '#/retrieval'
```

Then add, just after the `AnswerCardPayload` alias (around line 80):

```ts
/** The streaming wire envelope: the pipeline step events plus the three terminal
 *  events. The server serializes this over SSE; the client parses it. `card`
 *  carries the whole VERIFIED AnswerResult; the stream ends with exactly one of
 *  `done` (success, always after `card`) or `error` (failure, always before
 *  `card`). Consumers MUST ignore unknown event types (forward compatibility). */
export type StreamEvent =
  | PipelineStep
  | { type: 'card'; result: AnswerResult }
  | { type: 'done' }
  | { type: 'error'; message: string }
```

- [ ] **Step 2: Export from the workbench barrel**

In `src/workbench/index.ts`, add `StreamEvent` to the `export type { … } from './types'` block (alphabetical, near `ProposeResponse`):

```ts
  StreamEvent,
```

- [ ] **Step 3: Verify it typechecks**

Run: `pnpm run typecheck`
Expected: PASS (no errors).

- [ ] **Step 4: Commit**

```bash
git add src/workbench/types.ts src/workbench/index.ts
git commit -m "$(cat <<'EOF'
feat(workbench): StreamEvent wire envelope (PipelineStep + card/done/error)

Extends the retrieval PipelineStep with the three terminal events. Imports
PipelineStep type-only so the workbench domain stays client-bundle-safe.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 5: `runAnswer` onStep + `sseResponse`/`runStreamRoute` + the streaming route

**Files:**

- Modify: `src/server/answer.ts` (add `onStep?` to `runAnswer`)
- Create: `src/server/stream.ts` (`sseResponse` + `runStreamRoute`)
- Modify: `src/server/index.ts` (export `runStreamRoute`)
- Create: `src/routes/api/answer.stream.ts` (the route)
- Regenerate: `src/routeTree.gen.ts` (via the vite plugin)
- Test: `src/server/stream.test.ts` (covers the pure `sseResponse`)

- [ ] **Step 1: Add the `onStep` param to `runAnswer`**

In `src/server/answer.ts`, add the import:

```ts
import type { StepEmitter } from '#/retrieval'
```

Change the signature and forward the emitter into both the orchestrator and the generate closure:

```ts
export async function runAnswer(
  cfg: ServiceEnv,
  question: string,
  onStep?: StepEmitter,
): Promise<AnswerResult> {
  return withSpan('invoke_agent', async (span) => {
    span.setAttribute(GEN_AI.OPERATION_NAME, OP.INVOKE_AGENT)
    const { embedder, reranker, generator, reasoner } =
      buildPipelineAdapters(cfg)
    const pool = createPool(cfg.connectionString)
    try {
      const [register, result] = await Promise.all([
        loadRegister(pool, acmeRegister.artifactId),
        answerQuestion(
          question,
          {
            retrieve: (q) => retrieve(pool, { embedder, reranker }, q),
            generate: (q, hits) =>
              generateAnswer(q, hits, { generator }, undefined, onStep),
            reasoner,
          },
          undefined,
          onStep,
        ),
      ])
      if (register === null) {
        throw new Error(
          `register "${acmeRegister.artifactId}" is not seeded — run \`pnpm run db:migrate\` then \`pnpm run seed:register\``,
        )
      }
      const card = buildAnswerResult(question, result, register)
      span.setAttribute('answer.kind', card.kind)
      span.setAttribute('answer.route', result.route.complexity)
      return card
    } finally {
      await pool.end()
    }
  })
}
```

- [ ] **Step 2: Write the failing `sseResponse` test**

Create `src/server/stream.test.ts`:

```ts
// src/server/stream.test.ts
import { describe, expect, it } from 'vitest'
import type { StreamEvent } from '#/workbench'
import { sseResponse } from './stream'

async function bodyText(res: Response): Promise<string> {
  return await res.text()
}

describe('sseResponse', () => {
  it('streams emitted frames then a terminal done, with the SSE content type', async () => {
    const res = sseResponse(
      async (emit: (e: StreamEvent) => void) => {
        emit({ type: 'route', complexity: 'cheap', signals: [] })
        emit({
          type: 'card',
          result: {
            kind: 'refused',
            question: 'q',
            reason: 'no_retrieval',
            route: { complexity: 'cheap', signals: [], iterations: 1 },
          },
        })
      },
      { route: '/api/answer/stream', failureMessage: 'Answering failed.' },
    )
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    const text = await bodyText(res)
    expect(text).toContain('event: route')
    expect(text).toContain('event: card')
    expect(text.trimEnd().endsWith('event: done\ndata: {"type":"done"}')).toBe(
      true,
    )
    expect(text).not.toContain('event: error')
  })

  it('emits an in-band error (not a throw) and no done when produce throws', async () => {
    const res = sseResponse(
      async () => {
        throw new Error('boom: secret internal detail')
      },
      { route: '/api/answer/stream', failureMessage: 'Answering failed.' },
    )
    const text = await bodyText(res)
    expect(text).toContain('event: error')
    expect(text).toContain('Answering failed.')
    expect(text).not.toContain('secret internal detail') // safe message only
    expect(text).not.toContain('event: done')
  })
})
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `pnpm test src/server/stream.test.ts`
Expected: FAIL — module `./stream` not found.

- [ ] **Step 4: Implement `sseResponse` + `runStreamRoute`**

Create `src/server/stream.ts`:

```ts
// src/server/stream.ts
// The streaming sibling of runApiRoute. Two parts:
//  - sseResponse: PURE (no cloudflare:workers) — builds the ReadableStream
//    Response, runs the producer, terminates with exactly one of done | error,
//    and records an in-band error (never a thrown 500) on failure. Node-testable.
//  - runStreamRoute: the thin env + rate-limit wrapper (imports cloudflare:workers,
//    like runApiRoute), delegating the stream to sseResponse.
import { trace } from '@opentelemetry/api'
import { activeSpanId, activeTraceId, recordError } from '#/observability'
import { encodeSseFrame } from '#/shared'
import type { StreamEvent } from '#/workbench'
import type { WorkerEnv } from './env'
import { enforceRateLimit } from './rate-limit'
import type { RateLimiter } from './rate-limit'

type RateLimitedEnv = {
  AI_RATE_LIMITER?: RateLimiter
  API_RATE_LIMITER?: RateLimiter
}

/** Build the SSE Response. `produce` emits pipeline + `card` events; this wrapper
 *  appends the `done` terminal on success, or an `error` terminal (carrying the
 *  SAFE failureMessage) on a throw — matching runApiRoute's error contract, but
 *  in-band because the 200 status is already committed once streaming starts. */
export function sseResponse(
  produce: (emit: (e: StreamEvent) => void) => Promise<void>,
  opts: { route: string; failureMessage: string },
): Response {
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enc = new TextEncoder()
      const emit = (e: StreamEvent) =>
        controller.enqueue(enc.encode(encodeSseFrame(e.type, e)))
      try {
        await produce(emit)
        emit({ type: 'done' })
      } catch (err) {
        console.error(
          JSON.stringify({
            traceId: activeTraceId(),
            spanId: activeSpanId(),
            route: opts.route,
            error: err instanceof Error ? err.message : String(err),
          }),
        )
        const span = trace.getActiveSpan()
        if (span) recordError(span, err)
        emit({ type: 'error', message: opts.failureMessage })
      } finally {
        controller.close()
      }
    },
  })
  return new Response(stream, {
    headers: {
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    },
  })
}

/** Resolve env → rate-limit (a real 429 before any stream) → delegate to
 *  sseResponse. Mirrors runApiRoute; not unit-tested in node (cloudflare:workers). */
export async function runStreamRoute(opts: {
  route: string
  request: Request
  failureMessage: string
  limiter: (env: RateLimitedEnv) => RateLimiter | undefined
  produce: (env: WorkerEnv, emit: (e: StreamEvent) => void) => Promise<void>
}): Promise<Response> {
  const { env } = await import('cloudflare:workers')
  const ip = opts.request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const limited = await enforceRateLimit(
    opts.limiter(env as RateLimitedEnv),
    opts.route,
    ip,
  )
  if (limited) return limited
  return sseResponse((emit) => opts.produce(env as WorkerEnv, emit), {
    route: opts.route,
    failureMessage: opts.failureMessage,
  })
}
```

- [ ] **Step 5: Export `runStreamRoute` from the server barrel**

In `src/server/index.ts`, add after the `runApiRoute` export (line 10):

```ts
export { runStreamRoute } from './stream'
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `pnpm test src/server/stream.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 7: Create the streaming route**

Create `src/routes/api/answer.stream.ts`. The flat `.`-delimited filename maps to the URL `/api/answer/stream` (TanStack Router file-based routing), coexisting with `answer.ts`. `readQuestion` is duplicated deliberately — the route tree must not top-level-import `#/server` (it transitively pulls `pg`); the same inline-validation rationale as `answer.ts`.

```ts
import { createFileRoute } from '@tanstack/react-router'

// Streaming sibling of /api/answer (M3, D28): same gate-aware pipeline, but the
// step events are teed to the client over SSE and the verified card arrives as the
// `card` event. Worker-only deps are dynamically imported INSIDE the handler.

const MAX_QUESTION_CHARS = 500

/** Body must be { question: string } — inline check, no schema dep in the route
 *  tree (mirrors api/answer.ts; deliberately duplicated to keep the route bundle
 *  free of the #/server → pg transitive import). */
function readQuestion(raw: unknown): string | null {
  if (typeof raw !== 'object' || raw === null) return null
  const q = (raw as { question?: unknown }).question
  if (typeof q !== 'string') return null
  const trimmed = q.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_QUESTION_CHARS) return null
  return trimmed
}

export const Route = createFileRoute('/api/answer/stream')({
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

        const { runStreamRoute, serviceEnv, runAnswer } =
          await import('#/server')
        return runStreamRoute({
          route: '/api/answer/stream',
          request,
          failureMessage: 'Answering failed. Please try again.',
          limiter: (env) => env.AI_RATE_LIMITER,
          produce: async (env, emit) => {
            const result = await runAnswer(serviceEnv(env), question, emit)
            emit({ type: 'card', result })
          },
        })
      },
    },
  },
})
```

- [ ] **Step 8: Regenerate the route tree + typecheck**

The route tree (`src/routeTree.gen.ts`) is regenerated by the `tanstackStart()` vite plugin — NOT `tsr generate` (which omits the `@tanstack/react-start` augmentation). Run a build to regenerate it:

Run: `pnpm run build`
Expected: build succeeds; `src/routeTree.gen.ts` now contains an `ApiAnswerStreamRouteImport` from `./routes/api/answer.stream` and an `/api/answer/stream` path entry.

- [ ] **Step 9: Run typecheck + the server tests**

Run: `pnpm run typecheck && pnpm test src/server/stream.test.ts`
Expected: PASS.

- [ ] **Step 10: Commit**

```bash
git add src/server/answer.ts src/server/stream.ts src/server/index.ts src/routes/api/answer.stream.ts src/routeTree.gen.ts
git commit -m "$(cat <<'EOF'
feat(server): SSE streaming answer route (POST /api/answer/stream)

runAnswer grows an optional onStep emitter (JSON route + MCP unchanged). New
sseResponse builds the fetch-native ReadableStream with the terminal contract
(exactly one of done|error; error only before card; safe failureMessage in-band),
and runStreamRoute is the thin env + rate-limit wrapper. The flat answer.stream.ts
route maps to /api/answer/stream.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 6: `useAnswerStream` client hook

**Files:**

- Create: `src/components/workbench/use-answer-stream.ts`
- Test: `src/components/workbench/use-answer-stream.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/components/workbench/use-answer-stream.test.ts`:

```ts
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { encodeSseFrame } from '#/shared'
import type { AnswerResult, StreamEvent } from '#/workbench'
import { useAnswerStream } from './use-answer-stream'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const answered: AnswerResult = {
  kind: 'answered',
  question: 'q',
  answer: '15 days to acknowledge.',
  claims: [],
  passages: [],
  impact: [],
  artifactId: 'acme-first-party-claims-sop',
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

/** A Response whose body streams the given events as SSE frames. */
function sseResponseOf(events: StreamEvent[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder()
      for (const e of events)
        controller.enqueue(enc.encode(encodeSseFrame(e.type, e)))
      controller.close()
    },
  })
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  })
}

describe('useAnswerStream', () => {
  it('accumulates steps, then the card, then status done', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'route', complexity: 'cheap', signals: [] },
            { type: 'generate' },
            { type: 'verify', kept: 1, dropped: 0 },
            { type: 'card', result: answered },
            { type: 'done' },
          ]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(result.current.card).toEqual(answered)
    expect(result.current.steps.map((s) => s.type)).toEqual([
      'route',
      'generate',
      'verify',
    ])
  })

  it('sets an error from an in-band error event', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'generate' },
            { type: 'error', message: 'Answering failed.' },
          ]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toBe('Answering failed.')
  })

  it('treats EOF without done/error as a truncation error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([{ type: 'route', complexity: 'cheap', signals: [] }]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toMatch(/unexpectedly/i)
  })

  it('ignores an unknown event type and still renders the card', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'rerank', model: 'x' } as unknown as StreamEvent,
            { type: 'card', result: answered },
            { type: 'done' },
          ]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(result.current.card).toEqual(answered)
  })

  it('surfaces a non-OK pre-stream JSON error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'Rate limit exceeded. Please retry shortly.',
          }),
          {
            status: 429,
            headers: { 'content-type': 'application/json' },
          },
        ),
      ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toBe(
      'Rate limit exceeded. Please retry shortly.',
    )
  })

  it('surfaces a friendly message when the request rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toMatch(/Could not reach the server/)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/components/workbench/use-answer-stream.test.ts`
Expected: FAIL — module `./use-answer-stream` not found.

- [ ] **Step 3: Implement the hook**

Create `src/components/workbench/use-answer-stream.ts`:

```ts
// src/components/workbench/use-answer-stream.ts
import { useCallback, useRef, useState } from 'react'
import { createSseDecoder } from '#/shared'
import type { AnswerResult, PipelineStep, StreamEvent } from '#/workbench'

export type StreamStatus = 'idle' | 'streaming' | 'done' | 'error'

export type AnswerStream = {
  ask: (question: string) => void
  status: StreamStatus
  steps: PipelineStep[]
  card: AnswerResult | null
  error: string | null
  lastQuestion: string | null
}

const PIPELINE_TYPES = new Set([
  'route',
  'plan',
  'retrieve',
  'assess',
  'generate',
  'verify',
])
const TRUNCATED = 'The answer stream ended unexpectedly. Please retry.'
const UNREACHABLE =
  'Could not reach the server. Check your connection and try again.'

/** Drive POST /api/answer/stream: accumulate step events into a live timeline,
 *  apply the terminal contract (exactly one of done|error; EOF without either =
 *  truncation), and ignore unknown event types (forward compatibility). The
 *  `card` event is authoritative regardless of which steps arrived. */
export function useAnswerStream(): AnswerStream {
  const [status, setStatus] = useState<StreamStatus>('idle')
  const [steps, setSteps] = useState<PipelineStep[]>([])
  const [card, setCard] = useState<AnswerResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lastQuestion = useRef<string | null>(null)

  const ask = useCallback((question: string) => {
    lastQuestion.current = question
    setStatus('streaming')
    setSteps([])
    setCard(null)
    setError(null)

    void (async () => {
      let res: Response
      try {
        res = await fetch('/api/answer/stream', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question }),
        })
      } catch {
        setError(UNREACHABLE)
        setStatus('error')
        return
      }

      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as {
          error?: string
        } | null
        setError(body?.error ?? `Request failed (${res.status})`)
        setStatus('error')
        return
      }

      const reader = res.body.getReader()
      const textDecoder = new TextDecoder()
      const decode = createSseDecoder()
      let terminal: 'done' | 'error' | null = null

      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        for (const frame of decode(
          textDecoder.decode(value, { stream: true }),
        )) {
          let event: StreamEvent
          try {
            event = JSON.parse(frame.data) as StreamEvent
          } catch {
            continue // malformed frame — skip
          }
          if (PIPELINE_TYPES.has(event.type)) {
            setSteps((prev) => [...prev, event as PipelineStep])
          } else if (event.type === 'card') {
            setCard(event.result)
          } else if (event.type === 'done') {
            terminal = 'done'
          } else if (event.type === 'error') {
            terminal = 'error'
            setError(event.message)
          }
          // unknown event types fall through — ignored (forward compatibility)
        }
      }

      if (terminal === 'done') setStatus('done')
      else if (terminal === 'error') setStatus('error')
      else {
        setError(TRUNCATED)
        setStatus('error')
      }
    })()
  }, [])

  return { ask, status, steps, card, error, lastQuestion: lastQuestion.current }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/components/workbench/use-answer-stream.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
git add src/components/workbench/use-answer-stream.ts src/components/workbench/use-answer-stream.test.ts
git commit -m "$(cat <<'EOF'
feat(workbench): useAnswerStream hook consuming the SSE answer stream

Accumulates step events into a live timeline, applies the terminal contract
(done | error; EOF-without-either = truncation), ignores unknown event types,
and treats the card event as authoritative. Preserves the pre-stream 429/400
JSON error + network-failure handling of the old useMutation path.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 7: `<AssemblyTimeline>` component

**Files:**

- Create: `src/components/workbench/assembly-timeline.tsx`
- Test: `src/components/workbench/assembly-timeline.test.tsx`

- [ ] **Step 1: Write the failing test**

Create `src/components/workbench/assembly-timeline.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { PipelineStep } from '#/workbench'
import { AssemblyTimeline } from './assembly-timeline'

afterEach(cleanup)

const complexSteps: PipelineStep[] = [
  { type: 'route', complexity: 'complex', signals: ['multiple-sections'] },
  { type: 'plan', queries: 2 },
  { type: 'retrieve', round: 1, found: 6, total: 6 },
  { type: 'assess', sufficient: false, followups: 1 },
  { type: 'retrieve', round: 2, found: 3, total: 9 },
  { type: 'assess', sufficient: true, followups: 0 },
  { type: 'generate' },
  { type: 'verify', kept: 4, dropped: 1 },
]

describe('AssemblyTimeline', () => {
  it('collapses retrieve/assess rounds into one "Researching sources (N rounds)" line', () => {
    render(<AssemblyTimeline steps={complexSteps} status="streaming" />)
    expect(screen.getByText(/Researching sources \(2 rounds\)/)).toBeDefined()
    // not one line per round
    expect(screen.queryByText(/round 1/i)).toBeNull()
  })

  it('shows the verify line with grounded/dropped counts', () => {
    render(<AssemblyTimeline steps={complexSteps} status="streaming" />)
    expect(screen.getByText(/4 grounded, 1 dropped/)).toBeDefined()
  })

  it('collapses into a "How this answer was assembled" disclosure when done', () => {
    render(<AssemblyTimeline steps={complexSteps} status="done" />)
    expect(screen.getByText(/How this answer was assembled/)).toBeDefined()
  })

  it('renders even when only a generate step precedes a refusal (step-completion rule)', () => {
    // generate with no verify, status flipped to done by a refusal card — the
    // Generating line must not be stuck "active".
    render(<AssemblyTimeline steps={[{ type: 'generate' }]} status="done" />)
    expect(screen.getByText(/How this answer was assembled/)).toBeDefined()
    expect(screen.getByText(/Generating/)).toBeDefined()
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/components/workbench/assembly-timeline.test.tsx`
Expected: FAIL — module `./assembly-timeline` not found.

- [ ] **Step 3: Implement the component**

Create `src/components/workbench/assembly-timeline.tsx`:

```tsx
// src/components/workbench/assembly-timeline.tsx
import { Check, Dot, Loader2 } from 'lucide-react'
import type { PipelineStep } from '#/workbench'
import type { StreamStatus } from './use-answer-stream'

type Line = { key: string; label: string }

/** Project the raw step events into display lines, collapsing the loop's
 *  retrieve/assess rounds into a single "Researching sources (N rounds)" line so
 *  the complex path doesn't flash a row per round. */
function toLines(steps: PipelineStep[]): Line[] {
  const lines: Line[] = []
  let rounds = 0
  for (const s of steps) {
    switch (s.type) {
      case 'route': {
        const signals = s.signals.length > 0 ? ` · ${s.signals.join(', ')}` : ''
        lines.push({
          key: 'route',
          label: `Routed — ${s.complexity}${signals}`,
        })
        break
      }
      case 'plan':
        lines.push({ key: 'plan', label: `Planned ${s.queries} sub-queries` })
        break
      case 'retrieve':
        rounds = s.round
        break
      case 'assess':
        // folded into the research line; the round count is what the user needs
        break
      case 'generate':
        lines.push({ key: 'generate', label: 'Generating answer' })
        break
      case 'verify':
        lines.push({
          key: 'verify',
          label: `Verified — ${s.kept} grounded, ${s.dropped} dropped`,
        })
        break
    }
  }
  if (rounds > 0) {
    // insert the research line right after route/plan (before generate/verify)
    const insertAt = lines.findIndex(
      (l) => l.key === 'generate' || l.key === 'verify',
    )
    const research: Line = {
      key: 'research',
      label: `Researching sources (${rounds} ${rounds === 1 ? 'round' : 'rounds'})`,
    }
    if (insertAt === -1) lines.push(research)
    else lines.splice(insertAt, 0, research)
  }
  return lines
}

function Row({
  label,
  state,
}: {
  label: string
  state: 'done' | 'active' | 'pending'
}) {
  const Icon = state === 'active' ? Loader2 : state === 'done' ? Check : Dot
  return (
    <li className="flex items-center gap-2 text-sm">
      <Icon
        className={
          'size-4 shrink-0 ' +
          (state === 'active'
            ? 'animate-spin text-foreground'
            : state === 'done'
              ? 'text-emerald-600 dark:text-emerald-400'
              : 'text-muted-foreground')
        }
        aria-hidden
      />
      <span className={state === 'pending' ? 'text-muted-foreground' : ''}>
        {label}
      </span>
    </li>
  )
}

/** The live assembly timeline. While `streaming`, the last line shows an active
 *  spinner (step-completion rule: a step is active only until a later event —
 *  including the terminal card that flips status away from `streaming` — arrives).
 *  Once not streaming, it collapses into a provenance disclosure. */
export function AssemblyTimeline({
  steps,
  status,
}: {
  steps: PipelineStep[]
  status: StreamStatus
}) {
  const lines = toLines(steps)
  if (lines.length === 0) return null
  const lastActive = status === 'streaming' ? lines.length - 1 : -1

  const list = (
    <ul className="space-y-1.5">
      {lines.map((l, i) => (
        <Row
          key={l.key}
          label={l.label}
          state={i === lastActive ? 'active' : 'done'}
        />
      ))}
    </ul>
  )

  if (status === 'streaming') {
    return (
      <div
        className="rounded-lg border bg-muted/30 p-4"
        aria-live="polite"
        aria-busy="true"
      >
        <p className="mb-2 text-xs font-medium text-muted-foreground">
          Assembling answer
        </p>
        {list}
      </div>
    )
  }

  return (
    <details className="rounded-lg border bg-muted/20 px-4 py-2 text-muted-foreground">
      <summary className="cursor-pointer text-xs font-medium">
        How this answer was assembled ({lines.length} steps)
      </summary>
      <div className="pt-3">{list}</div>
    </details>
  )
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/components/workbench/assembly-timeline.test.tsx`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/components/workbench/assembly-timeline.tsx src/components/workbench/assembly-timeline.test.tsx
git commit -m "$(cat <<'EOF'
feat(workbench): AssemblyTimeline — live step timeline + provenance disclosure

Collapses the loop's retrieve/assess rounds into one "Researching sources (N
rounds)" line; shows verify grounded/dropped counts. While streaming, the last
line spins; on completion it collapses into a "How this answer was assembled"
<details>. Built on shadcn/lucide — no new dependency.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 8: Wire the workbench page + update its test

**Files:**

- Modify: `src/components/workbench/workbench-page.tsx`
- Modify: `src/components/workbench/workbench-page.test.tsx`

- [ ] **Step 1: Rewrite the page to use the streaming hook**

Replace the entire contents of `src/components/workbench/workbench-page.tsx`:

```tsx
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Button } from '#/components/ui/button'
import { AnswerCard } from './answer-card'
import { AssemblyTimeline } from './assembly-timeline'
import { QuestionForm } from './question-form'
import { RefusalCard } from './refusal-card'
import { useAnswerStream } from './use-answer-stream'

/** The M3 review-workbench ask surface: question in, a LIVE pipeline timeline
 *  while the answer assembles (D28 step-event streaming), then the verified card
 *  whole (answered or refused). Renders idle / streaming+timeline / card +
 *  provenance / retryable error. */
export function WorkbenchPage() {
  const stream = useAnswerStream()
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
      <QuestionForm
        onAsk={stream.ask}
        pending={stream.status === 'streaming'}
      />
      {stream.steps.length > 0 ? (
        <AssemblyTimeline steps={stream.steps} status={stream.status} />
      ) : null}
      {stream.status === 'error' ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" aria-hidden />
          <AlertTitle>Something went wrong</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{stream.error}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                stream.lastQuestion !== null && stream.ask(stream.lastQuestion)
              }
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {stream.status === 'done' && stream.card !== null ? (
        stream.card.kind === 'answered' ? (
          <AnswerCard payload={stream.card} />
        ) : (
          <RefusalCard payload={stream.card} />
        )
      ) : null}
    </main>
  )
}
```

Note: the QuestionForm no longer needs the QueryClientProvider, but leaving the provider in the route tree is harmless. The skeleton loading card is replaced by the live timeline.

- [ ] **Step 2: Rewrite the page test for streaming**

Replace the entire contents of `src/components/workbench/workbench-page.test.tsx`:

```tsx
// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { encodeSseFrame } from '#/shared'
import type { AnswerResult, StreamEvent } from '#/workbench'
import { WorkbenchPage } from './workbench-page'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const answered: AnswerResult = {
  kind: 'answered',
  question: 'deadline?',
  answer: '15 days to acknowledge.',
  claims: [],
  passages: [],
  impact: [],
  artifactId: 'acme-first-party-claims-sop',
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

function sseResponseOf(events: StreamEvent[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder()
      for (const e of events)
        controller.enqueue(enc.encode(encodeSseFrame(e.type, e)))
      controller.close()
    },
  })
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  })
}

const renderPage = () => render(<WorkbenchPage />)
const askQuestion = (q: string) => {
  fireEvent.change(screen.getByLabelText('Question'), { target: { value: q } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
}

describe('WorkbenchPage (streaming)', () => {
  it('streams the timeline then renders the answer card', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponseOf([
          { type: 'route', complexity: 'cheap', signals: [] },
          { type: 'generate' },
          { type: 'verify', kept: 1, dropped: 0 },
          { type: 'card', result: answered },
          { type: 'done' },
        ]),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderPage()
    askQuestion('deadline?')
    expect(await screen.findByText('15 days to acknowledge.')).toBeDefined()
    expect(
      await screen.findByText(/How this answer was assembled/),
    ).toBeDefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/answer/stream',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ question: 'deadline?' }),
      }),
    )
  })

  it('renders a refusal card from a refused card event', async () => {
    const refused: AnswerResult = {
      kind: 'refused',
      question: 'q',
      reason: 'no_retrieval',
      route: { complexity: 'cheap', signals: [], iterations: 1 },
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'generate' },
            { type: 'card', result: refused },
            { type: 'done' },
          ]),
        ),
    )
    renderPage()
    askQuestion('unanswerable?')
    expect(await screen.findByText('No grounded answer')).toBeDefined()
  })

  it('shows a friendly message when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    )
    renderPage()
    askQuestion('deadline?')
    expect(
      await screen.findByText(
        'Could not reach the server. Check your connection and try again.',
      ),
    ).toBeDefined()
  })

  it('surfaces an in-band error with a retry that re-asks', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        sseResponseOf([{ type: 'error', message: 'Answering failed.' }]),
      )
      .mockResolvedValueOnce(
        sseResponseOf([{ type: 'card', result: answered }, { type: 'done' }]),
      )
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

- [ ] **Step 3: Run the page test**

Run: `pnpm test src/components/workbench/workbench-page.test.tsx`
Expected: PASS (4 tests).

- [ ] **Step 4: Run the full component test directory for regression**

Run: `pnpm test src/components/workbench`
Expected: PASS (all workbench component tests, including the untouched answer-card / refusal-card / impact-panel / diff-card / propose-fix / audit-trail tests).

- [ ] **Step 5: Commit**

```bash
git add src/components/workbench/workbench-page.tsx src/components/workbench/workbench-page.test.tsx
git commit -m "$(cat <<'EOF'
feat(workbench): stream the answer surface on the workbench page

Swap useMutation for useAnswerStream: a live AssemblyTimeline replaces the
spinner, the verified card renders on completion, and the timeline collapses to
a provenance disclosure. AnswerCard / RefusalCard untouched.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 9: Decisions & docs (graded deliverables)

**Files:**

- Modify: `DECISIONS.md` (append D28)
- Modify: `README.md` (roadmap checkbox + phrasing)
- Modify: `docs/architecture.md` (Layer 3 note)
- Modify: `docs/observability.md` (steps↔spans note)
- Modify: `CLAUDE.md` (status line)

- [ ] **Step 1: Append D28 to `DECISIONS.md`**

At the end of `DECISIONS.md` (after the D27 block), add:

```markdown
## D28 — Agent↔user streaming: hand-built step-event SSE (refines D17) · DECIDED · 2026-06-13

The M3 streaming surface (deferred from M1 in D17). D17 named `@tanstack/ai` +
`useChat()` + token streaming; this refines that for the surface we actually have.

**What streams.** Pipeline **step events** (route → retrieve → assess → generate →
verify), then the verified card whole — **not** raw answer tokens. The pipeline is
verify-then-emit: `generateAnswer` returns structured claims, then a deterministic
guard drops the unsupported ones. Token streaming would show ungrounded text and
retract it — the inverse of the refuse-guard ethos. D17's own phrasing ("typed
discriminated-union over stream chunks") already points at structured events.

**Transport.** A hand-built fetch-native SSE `ReadableStream` over a new
`POST /api/answer/stream`; **no** `@tanstack/ai*` dependency. `runAnswer` grows an
optional `onStep` emitter; the JSON `/api/answer` route and the MCP
`ask_compliance_question` tool are byte-for-byte unchanged. D17 explicitly permits
this ("hand-build on `useChat` if a headless primitive is missing"). `useChat` is
**deferred**: it models a multi-turn token chat, but this surface is single-shot +
verify-then-emit.

**Invariants.** The wire is **forward-compatible** — consumers must ignore unknown
event types, so a future event can't break an old client. The span↔step-event
coupling is **one-way**: spans stay the observability source of truth; step events
are a user-facing projection emitted _inside_ span scopes, never instrumentation
primitives. The stream's terminal contract: exactly one of `done` (success, after
`card`) or `error` (failure, before `card`); EOF without either is a truncation.

**AG-UI.** The protocol intentionally mirrors AG-UI concepts (step lifecycle over
SSE), reducing future migration cost, but **no compatibility claim is made** until
verified against AG-UI documentation — a prerequisite only if a `@tanstack/ai`
adoption is ever taken up (CopilotKit drop-in tripwire, D17). `@tanstack/ai` +
`@tanstack/ai-react` stay the deferred path; AsyncIterable orchestration is deferred
until a second in-process consumer appears.
```

- [ ] **Step 2: Update the README roadmap**

In `README.md`, change the M3 roadmap line (currently line ~116) from:

```markdown
- [ ] TanStack AI streaming surface (deferred here from M1, D17)
```

to:

```markdown
- [x] TanStack AI streaming surface (deferred here from M1, D17) — step-event SSE; D28
```

- [ ] **Step 3: Update the README status note about non-streamed M2**

In `README.md`, find the "Local development" paragraph clause stating "M2 runs non-streamed" / the workbench is request/response, and update it to note the answer surface now streams pipeline step events over SSE (the workbench page line ~153–155 region). Concretely, in the workbench-page description paragraph, append a sentence:

```markdown
The answer surface now **streams** — `POST /api/answer/stream` tees each pipeline step (route → retrieve → assess → generate → verify) to a live **assembly timeline** over SSE, then delivers the verified card whole; the timeline collapses into a "How this answer was assembled" provenance disclosure (D28). The non-streaming `POST /api/answer` stays for MCP + programmatic use.
```

- [ ] **Step 4: Update `docs/architecture.md`**

In the Layer 3 (Agent / Copilot UI) section, add a sentence noting the agent↔user surface streams pipeline step events over SSE (`POST /api/answer/stream`), card-on-completion, hand-built per D28 (no `@tanstack/ai`). Match the surrounding prose style.

- [ ] **Step 5: Update `docs/observability.md`**

Add a short note that the user-facing step events and the OTel spans are two views of the same milestones, with a one-way dependency (spans are the source of truth; step events are a projection emitted inside span scopes, never instrumentation primitives) — D28.

- [ ] **Step 6: Update the `CLAUDE.md` status line**

In `CLAUDE.md`, extend the M3 status sentence to record the streaming slice — that the answer surface streams pipeline step events over a hand-built SSE `POST /api/answer/stream` (`src/server/stream.ts`, `useAnswerStream` + `AssemblyTimeline`), no `@tanstack/ai`, behind D28. Keep it factual and consistent with the existing dense status paragraph; add nothing speculative.

- [ ] **Step 7: Commit**

```bash
git add DECISIONS.md README.md docs/architecture.md docs/observability.md CLAUDE.md
git commit -m "$(cat <<'EOF'
docs(m3): record the streaming surface (D28) + check the roadmap box

D28 refines D17: hand-built step-event SSE, useChat deferred, forward-compat +
one-way span→step invariants. README roadmap box checked; architecture +
observability + CLAUDE.md status updated.

Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>
EOF
)"
```

---

## Task 10: Full validation gate

**Files:** none (verification only).

- [ ] **Step 1: Run the canonical gate**

Run: `pnpm check`
Expected: PASS — `typecheck + lint + format:check + test` all green. (`src/retrieval/index-corpus.test.ts` can intermittently time out under load — re-run if only that fails; it is a known flake, not a regression.)

- [ ] **Step 2: If `format:check` flags files, format and re-commit**

Run: `pnpm run format`
Then if anything changed:

```bash
git add -A
git commit -m "style: oxfmt the streaming surface files"
```

- [ ] **Step 3: Manual smoke (optional, recommended)**

With the local DB up (`pnpm run db:setup`) and `FAKE_AI=1` in `.dev.vars`, run `pnpm dev`, open `/`, ask the two sample questions, and confirm: the live timeline streams (the complex sample shows "Researching sources (2 rounds)"), the verified card renders, and the timeline collapses to the provenance disclosure. Refusals render as a card; the timeline still completes.

---

## Self-review (completed during planning)

**Spec coverage:** every spec section maps to a task — architecture/emitter (T1, T2, T5), wire envelope + framing (T3, T4), terminal contract + forward-compat + one-way dependency (T1/T2 emits-inside-spans, T5 `sseResponse`, T6 hook, T4 type doc), server route + error contract (T5), client hook + timeline + card-unchanged + graceful degradation (T6, T7, T8), decisions/docs (T9), the full TDD test list (woven through T1–T8), and the validation gate (T10). The step-completion rule (refinement #9) is realized in T7's timeline + tested; forward-compat (#7) in T3/T6 tests; one-way dependency (#8) in the emit-after-span placement (T1/T2). Out-of-scope items (propose streaming, `@tanstack/ai`, token streaming, AsyncIterable) are not implemented.

**Type consistency:** `PipelineStep`/`StepEmitter` (T1) ⊂ `StreamEvent` (T4); `runAnswer(cfg, question, onStep?)` (T5) matches `answerQuestion(query, deps, params?, onStep?)` (T1) + `generateAnswer(query, hits, deps, params?, onStep?)` (T2); `sseResponse`/`runStreamRoute` (T5) consume `StreamEvent`; `useAnswerStream` returns `{ ask, status, steps, card, error, lastQuestion }` consumed verbatim by the page (T8) and asserted in its test (T6); `AssemblyTimeline({ steps, status })` (T7) matches the page's usage (T8). `encodeSseFrame`/`createSseDecoder` (T3) are used identically by `sseResponse` (T5) and the hook + test helpers (T6/T8).

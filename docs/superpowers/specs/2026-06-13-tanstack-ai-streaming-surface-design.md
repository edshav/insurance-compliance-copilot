# Pipeline step-event streaming for the answer surface — design

**Status:** design recorded, pre-implementation. The four scoping forks were resolved
with the user this session (stream **pipeline step events**, preserving verify-then-emit ·
**hand-built lean SSE** transport, no new deps · **answer surface only**, propose deferred ·
**step timeline → verified card** rendering). Nine refinements were settled across two
external design-review rounds (round 2 landed "Approve with minor comments") and are folded
in below ("Review refinements folded in").
**Date:** 2026-06-13
**Roadmap slice:** M3 → "TanStack AI streaming surface (deferred here from M1, D17)"
([README roadmap](../../../README.md#roadmap)) — the last unchecked M3 line.
**Relevant decisions:** D6 (agent↔user surface; generative-UI answer cards + HITL), D9
(TanStack AI half stands; AG-UI a future drop-in), D16/D17 (React; D17 literally names
`@tanstack/ai` + `@tanstack/ai-react` + `useChat()` and "streaming citation card off
`useChat()` — typed discriminated-union over stream chunks"), D8 (domain folders +
import-boundary lint rule; modules import each other's public index), D27 (the `runApiRoute`
error/rate-limit contract this slice extends for streaming). **This slice refines D17** —
see the new **D28** it records.

## Context & scope

M1 (retrieval) and M2 (workbench + MCP) are complete; M3's eval and observability slices
have landed. This is the **final M3 slice**: the agent↔user **streaming** surface deferred
from M1 in D17. Today the workbench is request/response — `POST /api/answer` returns a
whole `AnswerCardPayload`, the page `useMutation`'s it and renders a spinner until the full
card arrives.

**The reframe that defines this slice.** D17 names `@tanstack/ai` + `useChat()` and "token
streaming." But the pipeline is **verify-then-emit**: `generateAnswer` returns a full
structured object of claims-with-citations, and a deterministic post-generation step
**verifies each claim against the retrieved passages and drops the unsupported ones** (the
refuse-guard centerpiece). The final answer text is _derived from verified claims_, and the
card also needs the full claim set + a DB read to compute register-impact rows. So naïve
token streaming would _show ungrounded text and then retract it_ — the inverse of the
project's "cite or refuse" ethos. D17's own phrasing — "typed discriminated-union over
stream chunks" — points at **structured events**, not raw tokens.

Accordingly this slice streams **pipeline step events** (routing → retrieving → assessing →
generating → verifying), then delivers the **final verified card whole**. It is largely a
_tee_ off orchestration milestones the observability layer already instruments — no new
retrieval business logic, no change to the verify-then-emit trust model.

**Decisions locked with the user this session (the four forks):**

1. **What streams →** pipeline step events, not answer tokens (preserves verify-then-emit).
2. **Transport →** hand-built lean SSE over a fetch-native `ReadableStream`; **no** new
   pre-1.0 deps (`@tanstack/ai*` not installed). D17 permits this: "hand-build on `useChat`
   if a headless primitive is missing." Records **D28** refining D17.
3. **Scope →** answer surface (`/api/answer`) only; propose-fix streaming deferred (additive).
4. **Rendering →** a live step timeline that collapses into a "How this answer was
   assembled" provenance disclosure above the **unchanged** `AnswerCard`.

**Out of scope (YAGNI / deferred, all additive without rewrite):** propose-fix streaming;
`@tanstack/ai` `useChat` adoption; raw answer-token streaming; progressive card build-up;
AsyncIterable orchestration (see "Why callback, not AsyncIterable").

## Architecture — one service, two transports

`runAnswer` stays the single source of truth. It grows an **optional emitter**:

```ts
runAnswer(cfg: ServiceEnv, question: string, onStep?: (e: PipelineStep) => void): Promise<AnswerResult>
```

- The existing JSON `POST /api/answer` route and the MCP `ask_compliance_question` tool
  call it **with no emitter** → byte-for-byte unchanged behavior, all current tests pass.
- The new streaming route passes an emitter that enqueues SSE frames.

The emitter threads into the two functions that own step boundaries, both as an **optional
last param defaulting to no-op**, so every existing caller is untouched:

- `answerQuestion(query, deps, params?, onStep?)` (`src/retrieval/loop/orchestrate.ts`) —
  emits `route`, `plan` (complex only), `retrieve` (per round), `assess` (per round).
- `generateAnswer(query, hits, deps, params?, onStep?)` (`src/retrieval/generate/`) — emits
  `generate` (a start marker) then `verify` (kept/dropped) at its existing `verify_claims`
  span boundary.

`runAnswer` builds the `generate` closure to forward `onStep`
(`generate: (q, hits) => generateAnswer(q, hits, { generator }, undefined, onStep)`), so
both levels feed one stream. The orchestrator's `loadRegister`/`answerQuestion` `Promise.all`
is unchanged; step events arrive live during `answerQuestion`, and the `card` event is built
(via `buildAnswerResult`) after both resolve.

**Steps and spans are two views of the same milestones.** `classify_complexity`, the
retrieve rounds, and `verify_claims` are already OpenTelemetry span boundaries (D27). This
slice tees a user-facing view off the same points; it adds emits, not control flow. The
`withSpan('invoke_agent')` wrapper around `runAnswer` is unchanged.

**The dependency is strictly one-way: span → step event (review refinement #8).** Spans
remain the source of observability truth; step events are a **user-facing projection** and
must never become instrumentation primitives. A span boundary may emit a step event; an
`onStep` call must never replace, drive, or stand in for a `withSpan(...)` — that would let
UX concerns leak into the observability layer and breed hidden coupling between the two.
Concretely: `onStep` is always emitted _inside_ an existing span scope, never instead of one.

## The wire — typed envelope + dumb framing

A single discriminated union over a `type` field, split across two domains to respect the
import boundary (`retrieval → workbench`, downhill only):

```ts
// #/retrieval — emitted by the pipeline; client-bundle-safe via `import type`
export type PipelineStep =
  | { type: 'route'; complexity: 'cheap' | 'complex'; signals: string[] }
  | { type: 'plan'; queries: number }
  | { type: 'retrieve'; round: number; found: number; total: number }
  | { type: 'assess'; sufficient: boolean; followups: number }
  | { type: 'generate' } // start marker (no payload)
  | { type: 'verify'; kept: number; dropped: number } // finish: dropped = trust signal

// #/workbench — extends with terminal events; imports PipelineStep type-only
export type StreamEvent =
  | PipelineStep
  | { type: 'card'; result: AnswerResult } // the VERIFIED card, whole
  | { type: 'done' } // authoritative completion
  | { type: 'error'; message: string } // safe message, never the raw error
```

**Why `generate` is a payload-less start marker (review refinement #2).** The other steps
are _completion_ events — they fire after the step and so can carry counts known only
afterward; that works because they are fast. Generation is the multi-second long pole, the
one step the user waits on, so a completion-only event leaves dead air during exactly the
wait that needs feedback. `generate` therefore fires as a **start** marker (lets the UI show
"Generating…" active during the LLM call); the meaningful finish numbers ride on `verify`.
The raw claims count is dropped as noise, but `verify.dropped` stays — "4 claims grounded,
**1 unsupported dropped**" is the refuse-guard's signature trust signal, not noise.

**Refusal paths + the step-completion rule (review refinement #9).** Three refusal shapes,
and how the timeline stays honest _and_ structurally complete on each:

- **Pre-gate refusal** (no retrieval / below floor): short-circuits with **no LLM spend**, so
  `generate` is emitted only _after_ the pre-gate — neither `generate` nor `verify` fires.
- **Model-instructed refusal**: the LLM **did run** and chose to refuse, so `generate`
  fires (those seconds were real work — "Generating…" is truthful, not false progress); no
  `verify` follows (there are no claims to verify). The `card` carries the refusal.
- **All-claims-dropped refusal**: the LLM produced claims, verification dropped every one, so
  `generate` → `verify{kept:0, dropped:N}` → refusal `card` (a genuine, honest verify ran).

To keep the timeline complete without fabricating events, the renderer follows **one general
rule: a step shown active is marked complete the moment any later event arrives** (the next
step, `verify`, or a terminal `card`/`error`). So "Generating…" resolves the instant the
refusal `card` arrives — no perpetual spinner. This rule is required _anyway_ (the pre-gate
path emits no `generate`/`verify` at all, yet must still resolve via the `card`), which is
exactly why a fabricated `verify{kept:0,dropped:0}` on the model-refusal path is rejected as
redundant **and** dishonest (it would assert a verification that never ran). The `card` is
authoritative regardless of which steps preceded it.

**Framing is dumb and single-sourced.** `src/shared/sse.ts` (exported from `#/shared`,
pure, no deps) provides generic `encodeSseFrame(name: string, data: unknown): string` and a
streaming `createSseDecoder()` that parses `event:`/`data:` frames across chunk boundaries.
It is _generic over `{ type: string }`_ — it never imports `StreamEvent` (that would invert
the boundary; `#/shared` is below `#/workbench`). The server serializes `StreamEvent`, the
client parses it, and the byte format lives in exactly one module — the same "single source
so they can't disagree" pattern as `#/shared/text-match.ts` (shared by the refuse guard and
the span scorer).

**SSE frame shape:**

```
event: route
data: {"complexity":"complex","signals":["multi-clause"]}

event: retrieve
data: {"round":1,"found":8,"total":8}

event: card
data: {"kind":"answered", ...AnswerResult}

event: done
data: {}
```

### Terminal contract (review refinement #3 + #4)

The stream's end is **explicit**, not inferred from EOF:

- A stream ends with **exactly one** of `done` or `error` — never both.
- **Success:** `…steps… → card → done → EOF`. `done` is the authoritative completion
  signal.
- **Failure:** `…steps… → error → EOF` — always _before_ `card`. (`card` is built from the
  already-resolved `AnswerResult`; nothing between `card` and `done` can fail except the
  enqueue itself, so an `error` never follows a `card`.)
- **Never** `error → done`, `card → error`, or anything after `done`.
- **Client rule:** EOF seen with neither `done` nor `error` ⇒ treat as a **truncation
  error** (e.g. a dropped connection mid-stream). This is _why_ `done` is kept rather than
  relying on bare EOF: with an `error` channel in play, bare EOF is otherwise ambiguous
  between clean success and a severed connection after `card`.
- **Forward compatibility (review refinement #7):** **consumers must ignore unknown event
  types.** SSE is effectively an external protocol, so a later event (e.g. a future
  `{ type: 'rerank' }`) must never break an existing client — the decoder skips frames whose
  `type` it doesn't recognize rather than throwing. Only the terminal events (`done`/`error`)
  and the absence-of-terminal rule above drive control flow; every other event is advisory.

## Server — streaming route + error contract

- **`POST /api/answer/stream`** — a new file route alongside `src/routes/api/answer.ts`,
  reusing the same `readQuestion` validation (400 on a bad body, before any stream). _The
  exact file-route naming for the `/api/answer/stream` path is confirmed against TanStack
  Router's file-based-routing convention via `find-docs` at plan time_ (flat `answer.stream.ts`
  vs. nested `answer/stream.ts` vs. an `/api/answer-stream` fallback).
- **`runStreamRoute`** — a new HOF in `#/server`, sibling to `runApiRoute`, **sharing** its
  rate-limit and span-error pieces:
  - Rate limit is enforced **before** the stream starts → a real `429` (status is still
    mutable pre-body); reuses `enforceRateLimit` + the `AI_RATE_LIMITER` binding.
  - Returns a `200 text/event-stream` `ReadableStream`; inside it `runAnswer(env, question,
emit)` runs, then the route enqueues the `card` frame, then `done`, then closes.
  - A failure **after** streaming has begun cannot change status, so it becomes an **in-band
    `error` event** carrying the safe `failureMessage` (never the raw error), and the span
    error is recorded exactly as `runApiRoute` does. The `{ error }` safe-message contract of
    D27 is preserved in spirit.

`runStreamRoute` and `runApiRoute` share the rate-limit + span-error helpers so the two
routes stay DRY; they diverge only on response shaping (JSON-or-throw vs. SSE-with-in-band-error).

### Why callback, not AsyncIterable (review refinement #6)

`runAnswer(cfg, question, onStep?)` uses a callback emitter rather than
`for await (const e of runAnswerStream(...))`. Callback is chosen deliberately:

- **The non-streaming consumers want a return value, not a stream.** JSON `/api/answer` and
  MCP `ask_compliance_question` want the `AnswerResult` _return_. An AsyncIterable that
  yields events does not naturally return the result — it forces a callback↔iterator bridge
  or a _second_ orchestration entry point.
- **The leaf functions are callback-shaped already.** `answerQuestion` (`Promise.all`
  fan-outs + the sufficiency loop) and `generateAnswer` are tested, eval-gated retrieval
  code. Threading `onStep?.(…)` at existing points is a tee; converting both to `yield`-ing
  generators with `yield*` re-delegation is surgery on the load-bearing core — against this
  slice's "minimal seam, don't fork orchestration" discipline.
- **The useChat bridge is the wire, not the in-process shape.** `useChat` consumes an
  SSE/AG-UI stream _over the network_; the bridge point is the **wire format**, identical
  whether the server produces it from a callback or an iterator. AsyncIterable buys nothing
  there.

AsyncIterable is the deferred path **if a second in-process consumer ever appears** (the
only case where the callback's marginal awkwardness would compound).

## Client — hook + timeline, card unchanged

- **`useAnswerStream()`** (`src/components/workbench/use-answer-stream.ts`) replaces the
  page's `useMutation`. State: `{ steps: PipelineStep[]; status: 'idle' | 'streaming' |
'done' | 'error'; card: AnswerResult | null; error: string | null }`; exposes
  `ask(question)`. It does `fetch('/api/answer/stream', { method: 'POST', … })` →
  `res.body.getReader()` → `createSseDecoder()` → typed state updates, applying the terminal
  contract (EOF without `done`/`error` ⇒ truncation error).
- **`<AssemblyTimeline steps status />`** (`src/components/workbench/assembly-timeline.tsx`)
  — the live step list during `streaming`; on `done` it collapses into a `<details>` **"How
  this answer was assembled"** provenance disclosure above the card. Built on the existing
  shadcn/ui set + `lucide-react` icons (`Check` / `Loader2` / a dot) — **no new dependency**.
  **The loop's `retrieve`/`assess` rounds collapse under one "Researching sources (N rounds)"
  line** (review refinement #1) with a round counter, not N flashing rows; `route`, `plan`,
  `generate`, and `verify` render as their own lines (`verify` shows "N grounded, M dropped").
- **`<AnswerCard>` / `<RefusalCard>` are untouched** — they still receive a complete
  `AnswerResult` from the `card` event. The trust boundary is visual and real: streamed
  steps = process/provenance; the card = the verified artifact.
- **Graceful degradation:** the `card` event is authoritative regardless of how many step
  events arrived — a client that drops steps still renders the right card. A network failure
  before/at start → today's retryable error state; an in-band `error` event or a truncated
  stream → same. `Retry` re-runs `ask` with the last question.

## Decisions & docs (graded deliverables)

- **New `DECISIONS.md` D28** refining D17: step-event streaming, hand-built fetch-native
  SSE, `useChat` deferred (single-shot + verify-then-emit ≠ conversational token stream),
  wire kept AG-UI-_shaped_. The AG-UI line is stated carefully (review refinement #5): _"The
  protocol intentionally mirrors AG-UI concepts (step lifecycle over SSE), reducing future
  migration cost, but no compatibility claim is made until verified against AG-UI
  documentation."_ No "~zero/low cost" claim; no AG-UI verification is done in-slice (we do
  not adopt `@tanstack/ai` here — verifying an unused mapping is gold-plating). It is flagged
  as a prerequisite _if_ that adoption is ever taken up. D28 also records two invariants: the
  wire is **forward-compatible** (consumers ignore unknown event types), and the
  span↔step-event coupling is **one-way** (spans are observability truth; step events are a
  user-facing projection, never instrumentation primitives).
- **README roadmap:** check the box `TanStack AI streaming surface`; update the D17-era
  "M2 runs non-streamed" phrasing.
- **`docs/architecture.md`** (Layer 3): a note that the agent↔user surface now streams
  pipeline step events over SSE, card-on-completion. **`docs/observability.md`:** a note that
  step events and spans are two views of the same milestones.
- **CLAUDE.md:** extend the status line to mention the streaming answer surface; add nothing
  speculative.

## Testing (TDD — written first)

- **Pure / offline (no DB, no creds):**
  - `answerQuestion` emits the expected step sequence for cheap (`route` → `retrieve` →
    `generate` → `verify`) vs. complex (`route` → `plan` → `retrieve`×N → `assess`×N →
    `generate` → `verify`) via fake deps + a recording emitter.
  - `generateAnswer` emits, across the three refusal shapes: `generate` → `verify{kept,dropped}`
    on the answered path; `generate` with **no** `verify` on a model-instructed refusal;
    `generate` → `verify{kept:0,dropped:N}` on the all-claims-dropped refusal; and **no**
    `generate` at all before a pre-gate refusal.
  - `#/shared/sse` `encodeSseFrame`/`createSseDecoder` round-trip, **including a frame split
    across two decoder chunks** (the realistic streaming case) **and a frame whose `type` is
    unknown to the consumer** (decoder passes it through; the client state machine ignores it —
    forward compatibility).
- **Server:**
  - `runStreamRoute` returns `429` pre-stream under rate limit; sets `text/event-stream`;
    emits an in-band `error` event (not a thrown 500) on a post-start failure; emits the
    `done` terminal on success.
  - `runAnswer(onStep)` wiring forwards both orchestrator and generate-level steps (fakes).
- **Component (jsdom):**
  - `<AssemblyTimeline>` renders the rounds collapsed and the per-step lines; collapses to
    the provenance `<details>` on `done`; and marks the **active step complete when a later
    event arrives** — in particular a refusal `card` following `generate` resolves
    "Generating…" rather than leaving it spinning (the step-completion rule).
  - The workbench page, given a **mocked streaming `fetch`** (a `Response` whose body is a
    canned-SSE `ReadableStream`), shows the timeline then the `AnswerCard` on `card`/`done`,
    and the retryable error state on an `error` frame / truncated stream; an injected
    **unknown event type does not throw** and the card still renders (forward compatibility).
    Updates the existing `workbench-page.test.tsx`.

## Review refinements folded in

**Round 1:**

1. **Round noise →** `retrieve`/`assess` events stay granular; `<AssemblyTimeline>`
   aggregates them under one "Researching sources (N rounds)" line.
2. **`generate` semantics →** `generate` is now a payload-less **start** marker; `verify`
   carries the finish `{kept, dropped}`. Raw claims count dropped; `dropped` kept as the
   trust signal (partial pushback on "drop all numbers").
3. **Error-after-start →** explicit **terminal contract** added (exactly one of
   `done`/`error`; `error` only before `card`).
4. **`done` →** kept (one success model `card → done → EOF`); it disambiguates clean
   completion from a truncated stream, which is why bare EOF is insufficient.
5. **AG-UI claim →** softened to a no-compatibility-claim-until-verified statement; no
   in-slice verification.
6. **Callback vs AsyncIterable →** callback kept; rationale documented (return-value
   consumers, callback-shaped leaves, wire-is-the-bridge); one sub-claim corrected (the
   useChat benefit does not favor AsyncIterable). AsyncIterable deferred to a second
   in-process consumer.

**Round 2 (Approve with minor comments):**

7. **Forward compatibility →** an explicit wire guarantee added to the terminal contract:
   **consumers must ignore unknown event types** (the decoder passes unknown frames through;
   the client state machine skips them), so a future event can never break an old client.
   Covered by a `#/shared/sse` test and a workbench-page test.
8. **Dependency direction →** made explicit that the coupling is one-way **span → step
   event**: spans stay the observability source of truth, step events are a user-facing
   projection that must never become instrumentation primitives (`onStep` always fires
   _inside_ a span scope, never instead of one).
9. **`generate → refusal` without `verify` →** the reviewer's structural goal (no hanging
   "Generating…") is met by a general **step-completion rule** (an active step completes the
   moment any later event — including the terminal `card` — arrives) rather than by emitting a
   fabricated `verify{kept:0}`. Pushback rationale: on a model refusal the LLM genuinely ran,
   so `generate` is honest; a fabricated `verify` would assert a verification that never
   happened. The completion rule is needed anyway (the pre-gate path emits no
   `generate`/`verify`), making the fabricated event redundant.

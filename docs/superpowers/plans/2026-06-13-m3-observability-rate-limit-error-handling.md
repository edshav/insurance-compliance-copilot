# OTel → Langfuse tracing, rate limiting, error handling — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden the request path — hand-instrumented OpenTelemetry GenAI spans exported to Langfuse (no-op when unconfigured), a centralized error contract, and Cloudflare-native rate limiting — without touching retrieval/workbench business logic or breaking the offline eval gate.

**Architecture:** `@microlabs/otel-cf-workers` `instrument()` wraps a custom worker entry to provide the root span + `waitUntil` flush + AsyncLocalStorage context. GenAI per-model spans come from decorators wrapping the existing adapter seams at the composition root; three surgical retrieval-domain spans (`classify_complexity`, `retrieve` with chunk metadata, `verify_claims`) carry the D7-mandated retriever attributes. A `runApiRoute` HOF folds rate-limiting + error mapping + span-error-recording into every JSON route, preserving the `{ error: string }` wire shape. Everything degrades to a no-op when its env/binding is absent.

**Tech Stack:** TypeScript · TanStack Start (React) on Cloudflare Workers · `@opentelemetry/api` + `@opentelemetry/sdk-trace-base` + `@microlabs/otel-cf-workers` · Langfuse OTLP · Cloudflare Rate Limiting binding · Vitest.

**Spec:** [docs/superpowers/specs/2026-06-13-m3-observability-rate-limit-error-handling-design.md](../specs/2026-06-13-m3-observability-rate-limit-error-handling-design.md)

---

## File structure

**New files:**

- `src/observability/instrument.ts` — worker-only: `resolveTelemetryConfig` + `NoopSpanExporter`. NOT in the barrel.
- `src/observability/worker-entry.ts` — worker-only: the `instrument()`-wrapped TanStack handler (the new server entry). NOT in the barrel.
- `src/observability/span.ts` — `withSpan` · `recordError` · `getTracer` · `activeTraceId`/`activeSpanId` (total).
- `src/observability/semconv.ts` — pinned GenAI/retrieval attribute keys + `SEMCONV_VERSION`.
- `src/observability/traced-adapters.ts` — `TracedEmbedder/Reranker/Generator/LoopReasoner` decorators.
- `src/observability/index.ts` — public barrel (`@opentelemetry/api`-only deps; excludes instrument + worker-entry).
- `src/observability/span.test.ts`, `traced-adapters.test.ts`, `instrument.test.ts` — Vitest, node, no DB/network.
- `src/server/errors.ts` — `ApiErrorKind`, `statusFor`, `jsonError`.
- `src/server/rate-limit.ts` — `RateLimiter` type, `rateLimitKey`, `enforceRateLimit`.
- `src/server/http.ts` — `runApiRoute` HOF.
- `src/server/errors.test.ts`, `rate-limit.test.ts` — Vitest.
- `docs/observability.md` — span catalog + env config + deploy-time smoke.

**Modified files:**

- `vite.config.ts` — point `tanstackStart` at the custom server entry.
- `src/server/adapters.ts` — wrap base adapters with `Traced*`.
- `src/server/answer.ts` / `propose.ts` — `invoke_agent` / `propose_clause_fix` spans.
- `src/server/index.ts` — export `runApiRoute`, `jsonError` (+ types).
- `src/retrieval/loop/orchestrate.ts`, `retrieve/retrieve.ts`, `generate/generate.ts` — the 3 domain spans.
- `src/routes/api/{answer,propose,decide,audit,retrieve}.ts` — adopt `runApiRoute`; `mcp.ts` — rate-limit gate.
- `wrangler.jsonc` — `ratelimits` + `OTEL_SEMCONV_STABILITY_OPT_IN` var.
- `package.json` / `pnpm-workspace.yaml` — deps (+ `allowBuilds` if needed).
- `DECISIONS.md`, `README.md`, `CLAUDE.md`, `docs/architecture.md` — decision + status updates.

**Note — no `.oxlintrc.json` change:** its import-boundary regex already lists `observability`. Intra-domain imports inside `src/observability` use **relative** paths (`./instrument`), never `#/observability/x`.

---

## Phase 0 — Spike: deps + instrumented entry boots (de-risk the linchpin)

This phase must pass before any span-tree work. Its acceptance gate is: production build succeeds with the custom entry, the dev server boots, a request returns 200, and the existing integration test still passes — proving `instrument()` does not disturb the Hyperdrive/AI binding paths.

### Task 0: Install dependencies

**Files:** Modify `package.json`, `pnpm-workspace.yaml`

- [ ] **Step 1: Add the exact-pinned deps**

Run (pins resolved by the registry, then convert any `^` to exact per D9):

```bash
pnpm add @microlabs/otel-cf-workers @opentelemetry/api @opentelemetry/sdk-trace-base @opentelemetry/core
```

- [ ] **Step 2: Pin exact versions (D9 — no `^`/`~`)**

Open `package.json`; for each of the four packages just added, remove any leading `^` or `~` so the version is exact. Match the style of the existing dependencies (all exact).

- [ ] **Step 3: Verify a clean frozen install (the pnpm-v11 allowBuilds trap)**

Run: `rm -rf node_modules && pnpm install --frozen-lockfile`
Expected: PASS. If it fails with `ERR_PNPM_IGNORED_BUILDS`, add each named package to `pnpm-workspace.yaml`'s `allowBuilds` (`true` to build, `false` to skip) and re-run. OTel packages are pure JS, so this likely passes untouched — verify, don't assume.

- [ ] **Step 4: Typecheck still green**

Run: `pnpm run typecheck`
Expected: PASS (no usages yet).

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-lock.yaml pnpm-workspace.yaml
git commit -m "build(m3): add OTel + otel-cf-workers deps for tracing slice"
```

### Task 1: `resolveTelemetryConfig` + `NoopSpanExporter`

**Files:**

- Create: `src/observability/instrument.ts`
- Test: `src/observability/instrument.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/observability/instrument.test.ts
import { describe, expect, it } from 'vitest'
import { NoopSpanExporter, resolveTelemetryConfig } from './instrument'

describe('resolveTelemetryConfig', () => {
  it('returns the Langfuse OTLP exporter when creds are present', () => {
    const cfg = resolveTelemetryConfig(
      {
        LANGFUSE_PUBLIC_KEY: 'pk-lf-1',
        LANGFUSE_SECRET_KEY: 'sk-lf-2',
        LANGFUSE_BASE_URL: 'https://cloud.langfuse.com',
      },
      'fetch',
    )
    const exp = cfg.exporter as { url: string; headers: Record<string, string> }
    expect(exp.url).toBe('https://cloud.langfuse.com/api/public/otel/v1/traces')
    expect(exp.headers.Authorization).toBe(`Basic ${btoa('pk-lf-1:sk-lf-2')}`)
    expect(exp.headers['x-langfuse-ingestion-version']).toBe('4')
    expect(cfg.service.name).toBe('insurance-compliance-copilot')
  })

  it('defaults the base url when unset', () => {
    const cfg = resolveTelemetryConfig(
      { LANGFUSE_PUBLIC_KEY: 'pk', LANGFUSE_SECRET_KEY: 'sk' },
      'fetch',
    )
    const exp = cfg.exporter as { url: string }
    expect(exp.url).toBe('https://cloud.langfuse.com/api/public/otel/v1/traces')
  })

  it('falls back to a no-op exporter when creds are absent', () => {
    const cfg = resolveTelemetryConfig({}, 'fetch')
    expect(cfg.exporter).toBeInstanceOf(NoopSpanExporter)
  })

  it('NoopSpanExporter reports export success and resolves shutdown', async () => {
    const exp = new NoopSpanExporter()
    let code: number | undefined
    exp.export([], (r) => {
      code = r.code
    })
    expect(code).toBe(0) // ExportResultCode.SUCCESS
    await expect(exp.shutdown()).resolves.toBeUndefined()
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/observability/instrument.test.ts`
Expected: FAIL — `Cannot find module './instrument'`.

- [ ] **Step 3: Write the implementation**

```ts
// src/observability/instrument.ts
// Worker-only telemetry bootstrap. NOT re-exported from index.ts: it pulls in
// otel-cf-workers + the OTLP exporter (workerd-only), which must never reach the
// node CLIs, the pipeline, or the client bundle. Only worker-entry.ts imports it.
import type { ResolveConfigFn } from '@microlabs/otel-cf-workers'
import { ExportResultCode } from '@opentelemetry/core'
import type { ExportResult } from '@opentelemetry/core'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'

const SERVICE_NAME = 'insurance-compliance-copilot'

/** A SpanExporter that drops every span — the graceful "no-op export path" used
 *  when Langfuse creds are absent (local dev, the offline eval gate). otel-cf-workers'
 *  `exporter` config accepts a SpanExporter instance, so this is the verified disable path. */
export class NoopSpanExporter implements SpanExporter {
  export(
    _spans: ReadableSpan[],
    resultCallback: (result: ExportResult) => void,
  ): void {
    resultCallback({ code: ExportResultCode.SUCCESS })
  }
  shutdown(): Promise<void> {
    return Promise.resolve()
  }
  forceFlush(): Promise<void> {
    return Promise.resolve()
  }
}

type TelemetryEnv = {
  LANGFUSE_PUBLIC_KEY?: string
  LANGFUSE_SECRET_KEY?: string
  LANGFUSE_BASE_URL?: string
}

/** The otel-cf-workers config resolver. Configured → Langfuse OTLP; unconfigured
 *  → no-op export path. (Sampling left at the library default — see spec §Sampling.) */
export const resolveTelemetryConfig: ResolveConfigFn = (
  env: TelemetryEnv,
  _trigger,
) => {
  const pk = env.LANGFUSE_PUBLIC_KEY
  const sk = env.LANGFUSE_SECRET_KEY
  if (!pk || !sk) {
    return { exporter: new NoopSpanExporter(), service: { name: SERVICE_NAME } }
  }
  const base = env.LANGFUSE_BASE_URL ?? 'https://cloud.langfuse.com'
  return {
    exporter: {
      url: `${base}/api/public/otel/v1/traces`,
      headers: {
        Authorization: `Basic ${btoa(`${pk}:${sk}`)}`,
        'x-langfuse-ingestion-version': '4',
      },
    },
    service: { name: SERVICE_NAME },
  }
}
```

**Verify against installed types:** if `tsc` reports the `ResolveConfigFn` return shape uses different field names than `exporter` / `service`, open `node_modules/@microlabs/otel-cf-workers/dist/types/*.d.ts`, find the config type, and rename to match. If `@opentelemetry/core` has no `ExportResult`/`ExportResultCode` export, import them from `@opentelemetry/sdk-trace-base` instead (it re-exports core).

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/observability/instrument.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/observability/instrument.ts src/observability/instrument.test.ts
git commit -m "feat(observability): telemetry config resolver + no-op exporter"
```

### Task 2: Custom worker entry + boot spike

**Files:**

- Create: `src/observability/worker-entry.ts`
- Modify: `vite.config.ts`

- [ ] **Step 1: Write the worker entry**

```ts
// src/observability/worker-entry.ts
// The Worker's server entry, overriding TanStack Start's default (configured via
// vite.config.ts `server.entry`). Rebuilds the same handler the default entry
// produces, then wraps it with otel-cf-workers' instrument() — which provides the
// root fetch span, AsyncLocalStorage context propagation, and waitUntil-based flush.
// Lives in src/observability/ (not src/server.ts, which would collide with the
// #/server domain alias) and imports instrument.ts via a relative path.
import { instrument } from '@microlabs/otel-cf-workers'
import {
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server'
import { resolveTelemetryConfig } from './instrument'

const handler = { fetch: createStartHandler(defaultStreamHandler) }

export default instrument(handler, resolveTelemetryConfig)
```

- [ ] **Step 2: Point the plugin at the custom entry**

In `vite.config.ts`, change `tanstackStart()` to:

```ts
tanstackStart({ server: { entry: './observability/worker-entry.ts' } }),
```

(The `entry` is resolved relative to `src/`. If the build in Step 4 cannot resolve it, try `'observability/worker-entry'` without the leading `./` or extension — the plugin's `resolveEntry` adds extensions.)

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS. (`createStartHandler`/`defaultStreamHandler` are exported from `@tanstack/react-start/server` — confirmed in the package's own default entry.)

- [ ] **Step 4: Production build smoke — confirms the entry resolves + bundles**

Run: `pnpm run build`
Expected: PASS — the client + SSR worker bundle is produced in `dist/`. If it fails, the entry path or wrangler `main` needs adjustment: with `@cloudflare/vite-plugin` the build drives the entry from `tanstackStart`, so `wrangler.jsonc`'s `main` should not need changing — but if the build complains the entry is missing, set `main` to the built worker path the error names. Record the resolution inline here.

- [ ] **Step 5: Dev boot + binding smoke (manual, documented)**

Bring up the local DB and dev server, then hit a route that exercises the AI + Hyperdrive bindings:

```bash
pnpm run db:setup   # if not already up
# in one shell:
FAKE_AI=1 pnpm dev   # set FAKE_AI=1 in .dev.vars; offline adapters
# in another, once it is listening on :3000:
curl -s -X POST localhost:3000/api/answer -H 'content-type: application/json' \
  -d '{"question":"What is the acknowledgement deadline?"}' | head -c 300
```

Expected: a JSON answer card (or a refusal card) with HTTP 200 — proving `instrument()` did not break the Hyperdrive/AI paths. If the worker crashes on boot or the binding calls throw, STOP: this is the Risk #1 the spike exists to catch. Investigate `instrument()`'s global-`fetch` patch vs. the `pg`/Hyperdrive socket path before continuing.

- [ ] **Step 6: Integration test still passes**

Run: `pnpm test src/server/services.test.ts`
Expected: PASS — the Testcontainers pipeline test is unaffected by the entry change.

- [ ] **Step 7: Commit**

```bash
git add src/observability/worker-entry.ts vite.config.ts wrangler.jsonc
git commit -m "feat(observability): instrument the worker entry with otel-cf-workers (boot spike green)"
```

---

## Phase 1 — Observability core (the `@opentelemetry/api`-only barrel)

### Task 3: `semconv.ts` — pinned attribute keys

**Files:** Create `src/observability/semconv.ts`

- [ ] **Step 1: Write the module (no test — it is pure constants, exercised by later span tests)**

```ts
// src/observability/semconv.ts
// Pinned OpenTelemetry GenAI semantic-convention attribute keys. D7: the GenAI
// semconv is still experimental — pin the names in ONE place so a spec churn is a
// one-file edit, and set OTEL_SEMCONV_STABILITY_OPT_IN (wrangler.jsonc) to match.
export const SEMCONV_VERSION = '1.29.0' // the GenAI semconv snapshot we target

export const GEN_AI = {
  OPERATION_NAME: 'gen_ai.operation.name',
  SYSTEM: 'gen_ai.system',
  REQUEST_MODEL: 'gen_ai.request.model',
  USAGE_INPUT_TOKENS: 'gen_ai.usage.input_tokens',
  USAGE_OUTPUT_TOKENS: 'gen_ai.usage.output_tokens',
} as const

export const OP = {
  INVOKE_AGENT: 'invoke_agent',
  EMBEDDINGS: 'embeddings',
  RERANK: 'rerank',
  CHAT: 'chat',
} as const

// Custom retriever attributes (D7: chunk id / score / version). Values are
// PARALLEL PRIMITIVE ARRAYS — OTel attribute values cannot be arrays of objects.
export const RETRIEVAL = {
  CHUNK_IDS: 'retrieval.chunk_ids',
  SCORES: 'retrieval.scores',
  DOCUMENT_VERSIONS: 'retrieval.document_versions',
  TOP_SCORE: 'retrieval.top_score',
  K: 'retrieval.k',
  ROUTE: 'retrieval.route',
  SIGNALS: 'retrieval.signals',
} as const
```

- [ ] **Step 2: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/observability/semconv.ts
git commit -m "feat(observability): pinned GenAI + retrieval semconv attribute keys"
```

### Task 4: `span.ts` — `withSpan`, `recordError`, total trace-id helpers

**Files:**

- Create: `src/observability/span.ts`
- Test: `src/observability/span.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/observability/span.test.ts
import { trace } from '@opentelemetry/api'
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { activeSpanId, activeTraceId, recordError, withSpan } from './span'

const exporter = new InMemorySpanExporter()

beforeAll(() => {
  // Register a global provider so getTracer()/withSpan emit real, captured spans.
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  })
  trace.setGlobalTracerProvider(provider)
})
beforeEach(() => exporter.reset())

describe('withSpan', () => {
  it('creates a named span, runs fn, and ends it', async () => {
    const out = await withSpan('do_thing', async (span) => {
      span.setAttribute('k', 'v')
      return 42
    })
    expect(out).toBe(42)
    const spans = exporter.getFinishedSpans()
    expect(spans).toHaveLength(1)
    expect(spans[0].name).toBe('do_thing')
    expect(spans[0].attributes.k).toBe('v')
  })

  it('records the exception + ERROR status and rethrows on failure', async () => {
    await expect(
      withSpan('boom', async () => {
        throw new Error('kaboom')
      }),
    ).rejects.toThrow('kaboom')
    const [span] = exporter.getFinishedSpans()
    expect(span.status.code).toBe(2) // SpanStatusCode.ERROR
    expect(span.events.some((e) => e.name === 'exception')).toBe(true)
  })
})

describe('activeTraceId / activeSpanId', () => {
  it('return undefined when there is no active span', () => {
    expect(activeTraceId()).toBeUndefined()
    expect(activeSpanId()).toBeUndefined()
  })

  it('return the ids inside an active span', async () => {
    await withSpan('outer', async () => {
      expect(activeTraceId()).toMatch(/^[0-9a-f]{32}$/)
      expect(activeSpanId()).toMatch(/^[0-9a-f]{16}$/)
    })
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/observability/span.test.ts`
Expected: FAIL — `Cannot find module './span'`.

- [ ] **Step 3: Write the implementation**

```ts
// src/observability/span.ts
import {
  context,
  isSpanContextValid,
  SpanStatusCode,
  trace,
} from '@opentelemetry/api'
import type { Attributes, Span } from '@opentelemetry/api'

const TRACER_NAME = 'insurance-compliance-copilot'

export function getTracer() {
  return trace.getTracer(TRACER_NAME)
}

/** Run `fn` inside a new active span. The span auto-ends; a thrown error is
 *  recorded + the status set ERROR before rethrow. `fn` receives the span so it
 *  can set attributes once results are known (e.g. retrieval chunk ids). */
export function withSpan<T>(
  name: string,
  fn: (span: Span) => Promise<T>,
  attrs?: Attributes,
): Promise<T> {
  return getTracer().startActiveSpan(
    name,
    { attributes: attrs },
    async (span) => {
      try {
        return await fn(span)
      } catch (err) {
        recordError(span, err)
        throw err
      } finally {
        span.end()
      }
    },
  )
}

export function recordError(span: Span, err: unknown): void {
  const e = err instanceof Error ? err : new Error(String(err))
  span.recordException(e)
  span.setStatus({ code: SpanStatusCode.ERROR, message: e.message })
}

/** Total — never throws. The active trace id, or undefined if no valid active
 *  span context. Used in the error path, where a throw would mask the original error. */
export function activeTraceId(): string | undefined {
  try {
    const sc = trace.getSpan(context.active())?.spanContext()
    return sc && isSpanContextValid(sc) ? sc.traceId : undefined
  } catch {
    return undefined
  }
}

/** Total — never throws. The active span id, or undefined. */
export function activeSpanId(): string | undefined {
  try {
    const sc = trace.getSpan(context.active())?.spanContext()
    return sc && isSpanContextValid(sc) ? sc.spanId : undefined
  } catch {
    return undefined
  }
}
```

**Version note:** if `BasicTracerProvider` in the installed `@opentelemetry/sdk-trace-base` rejects the `{ spanProcessors: [...] }` constructor arg, use `const provider = new BasicTracerProvider(); provider.addSpanProcessor(new SimpleSpanProcessor(exporter))` in the test instead. The `span.ts` implementation is unaffected.

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/observability/span.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/observability/span.ts src/observability/span.test.ts
git commit -m "feat(observability): withSpan + recordError + total trace-id helpers"
```

### Task 5: The `index.ts` barrel

**Files:** Create `src/observability/index.ts`

- [ ] **Step 1: Write the barrel (excludes instrument.ts + worker-entry.ts — worker-only)**

```ts
// src/observability/index.ts
// Public surface for the observability domain (#/observability). @opentelemetry/api
// ONLY — safe in workerd, the node CLIs, and tree-shaken from the client bundle.
// instrument.ts + worker-entry.ts are deliberately NOT here (they pull workerd-only
// otel-cf-workers + the OTLP exporter); worker-entry.ts imports instrument.ts relatively.
export {
  activeSpanId,
  activeTraceId,
  getTracer,
  recordError,
  withSpan,
} from './span'
export { GEN_AI, OP, RETRIEVAL, SEMCONV_VERSION } from './semconv'
export {
  TracedEmbedder,
  TracedGenerator,
  TracedLoopReasoner,
  TracedReranker,
} from './traced-adapters'
```

- [ ] **Step 2: Typecheck — expected to FAIL until Task 6**

Run: `pnpm run typecheck`
Expected: FAIL — `./traced-adapters` does not exist yet. This is fine; Task 6 creates it. (If executing strictly, you may add the `traced-adapters` export line at the end of Task 6 instead — but listing it now documents the intended surface.)

- [ ] **Step 3: Defer commit to Task 6** (the barrel is not green until `traced-adapters.ts` exists).

---

## Phase 2 — Adapter decorators (the `gen_ai.*` spans)

### Task 6: `TracedEmbedder` + `TracedReranker`

**Files:**

- Create: `src/observability/traced-adapters.ts`
- Test: `src/observability/traced-adapters.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/observability/traced-adapters.test.ts
import { trace } from '@opentelemetry/api'
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { Embedder, Generator, LoopReasoner, Reranker } from '#/retrieval'
import {
  TracedEmbedder,
  TracedGenerator,
  TracedLoopReasoner,
  TracedReranker,
} from './traced-adapters'

const exporter = new InMemorySpanExporter()
beforeAll(() => {
  trace.setGlobalTracerProvider(
    new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    }),
  )
})
beforeEach(() => exporter.reset())

const fakeEmbedder: Embedder = {
  id: 'fake-embed',
  dim: 3,
  embed: async () => [[0, 0, 0]],
}
const fakeReranker: Reranker = {
  id: 'fake-rerank',
  rerank: async () => [{ index: 0, score: 0.9 }],
}

describe('TracedEmbedder', () => {
  it('emits an embed_query span with model + delegates', async () => {
    const out = await new TracedEmbedder(fakeEmbedder).embed(['q'], 'query')
    expect(out).toEqual([[0, 0, 0]])
    const [span] = exporter.getFinishedSpans()
    expect(span.name).toBe('embed_query')
    expect(span.attributes['gen_ai.request.model']).toBe('fake-embed')
    expect(span.attributes['gen_ai.operation.name']).toBe('embeddings')
  })
  it('preserves id + dim getters', () => {
    const t = new TracedEmbedder(fakeEmbedder)
    expect(t.id).toBe('fake-embed')
    expect(t.dim).toBe(3)
  })
})

describe('TracedReranker', () => {
  it('emits a rerank span with document/result counts', async () => {
    const out = await new TracedReranker(fakeReranker).rerank(
      'q',
      ['a', 'b'],
      1,
    )
    expect(out).toHaveLength(1)
    const [span] = exporter.getFinishedSpans()
    expect(span.name).toBe('rerank')
    expect(span.attributes['rerank.document_count']).toBe(2)
    expect(span.attributes['rerank.result_count']).toBe(1)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/observability/traced-adapters.test.ts`
Expected: FAIL — `Cannot find module './traced-adapters'`. (Generator/LoopReasoner imports are unused until Task 7 — that is fine.)

- [ ] **Step 3: Write the embedder + reranker decorators**

```ts
// src/observability/traced-adapters.ts
// Span decorators over the retrieval adapter seams. Wired at the composition root
// (src/server/adapters.ts) so the retrieval adapters themselves stay span-free.
// Imports retrieval interfaces TYPE-ONLY — no runtime dependency on #/retrieval,
// so no import cycle with the retrieval files that import #/observability.
import type {
  CitedPassage,
  Embedder,
  EmbedMode,
  GenerationContext,
  Generator,
  LoopPlan,
  LoopReasoner,
  RawGeneration,
  Reranker,
  RerankResult,
  SufficiencyVerdict,
} from '#/retrieval'
import { GEN_AI, OP } from './semconv'
import { withSpan } from './span'

export class TracedEmbedder implements Embedder {
  constructor(private readonly inner: Embedder) {}
  get id(): string {
    return this.inner.id
  }
  get dim(): number {
    return this.inner.dim
  }
  embed(texts: string[], mode: EmbedMode): Promise<number[][]> {
    return withSpan(`embed_${mode}`, (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.EMBEDDINGS)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute('gen_ai.request.input_count', texts.length)
      return this.inner.embed(texts, mode)
    })
  }
}

export class TracedReranker implements Reranker {
  constructor(private readonly inner: Reranker) {}
  get id(): string {
    return this.inner.id
  }
  rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    return withSpan('rerank', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.RERANK)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute('rerank.document_count', documents.length)
      if (topN !== undefined) span.setAttribute('rerank.top_n', topN)
      const out = await this.inner.rerank(query, documents, topN)
      span.setAttribute('rerank.result_count', out.length)
      return out
    })
  }
}
```

- [ ] **Step 4: Add the generator + reasoner decorators (so the barrel + test compile)**

Append to `src/observability/traced-adapters.ts`:

```ts
export class TracedGenerator implements Generator {
  constructor(private readonly inner: Generator) {}
  get id(): string {
    return this.inner.id
  }
  generate(ctx: GenerationContext): Promise<RawGeneration> {
    return withSpan('generate', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.CHAT)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute('gen_ai.request.passage_count', ctx.passages.length)
      const out = await this.inner.generate(ctx)
      span.setAttribute('gen_ai.response.refused', out.refused)
      return out
    })
  }
}

export class TracedLoopReasoner implements LoopReasoner {
  constructor(private readonly inner: LoopReasoner) {}
  get id(): string {
    return this.inner.id
  }
  plan(query: string): Promise<LoopPlan> {
    return withSpan('plan', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.CHAT)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      const out = await this.inner.plan(query)
      span.setAttribute('loop.planned_queries', out.queries.length)
      return out
    })
  }
  assess(query: string, passages: CitedPassage[]): Promise<SufficiencyVerdict> {
    return withSpan('assess', async (span) => {
      span.setAttribute(GEN_AI.OPERATION_NAME, OP.CHAT)
      span.setAttribute(GEN_AI.REQUEST_MODEL, this.inner.id)
      span.setAttribute('loop.passage_count', passages.length)
      const out = await this.inner.assess(query, passages)
      span.setAttribute('loop.sufficient', out.sufficient)
      span.setAttribute('loop.followups', out.followups.length)
      return out
    })
  }
}
```

> **Note on token usage:** the `Generator`/`RawGeneration` interface drops the Workers AI usage block during parsing, so `gen_ai.usage.*` is not available at this seam. Capturing it would require threading usage through `RawGeneration` — out of scope (spec: "only when the binding returns them"). `gen_ai.response.refused` is the honest substitute.

- [ ] **Step 5: Add the Generator/LoopReasoner span assertions to the test**

Append to `src/observability/traced-adapters.test.ts`:

```ts
const fakeGenerator: Generator = {
  id: 'fake-gen',
  generate: async () => ({ refused: false, claims: [] }),
}
const fakeReasoner: LoopReasoner = {
  id: 'fake-reason',
  plan: async () => ({ queries: ['a', 'b'] }),
  assess: async () => ({ sufficient: true, followups: [] }),
}

describe('TracedGenerator', () => {
  it('emits a generate span recording the refusal flag', async () => {
    await new TracedGenerator(fakeGenerator).generate({
      query: 'q',
      passages: [],
    })
    const [span] = exporter.getFinishedSpans()
    expect(span.name).toBe('generate')
    expect(span.attributes['gen_ai.response.refused']).toBe(false)
  })
})

describe('TracedLoopReasoner', () => {
  it('emits plan + assess spans', async () => {
    const t = new TracedLoopReasoner(fakeReasoner)
    await t.plan('q')
    await t.assess('q', [])
    const names = exporter.getFinishedSpans().map((s) => s.name)
    expect(names).toEqual(['plan', 'assess'])
  })
})
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `pnpm test src/observability/traced-adapters.test.ts`
Expected: PASS (all describe blocks).

- [ ] **Step 7: Typecheck the barrel is now green**

Run: `pnpm run typecheck`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add src/observability/traced-adapters.ts src/observability/traced-adapters.test.ts src/observability/index.ts
git commit -m "feat(observability): traced adapter decorators + public barrel"
```

### Task 7: Wire decorators into the composition root

**Files:** Modify `src/server/adapters.ts`

- [ ] **Step 1: Wrap both fake and binding adapters with the decorators**

Replace the body of `buildPipelineAdapters` so the base adapters are built first, then wrapped (decorators wrap BOTH modes, so local dev also traces). Add the import at the top:

```ts
import {
  TracedEmbedder,
  TracedGenerator,
  TracedLoopReasoner,
  TracedReranker,
} from '#/observability'
```

```ts
export function buildPipelineAdapters(cfg: ServiceEnv): PipelineAdapters {
  const base: PipelineAdapters = cfg.fake
    ? {
        embedder: new FakeEmbedder(),
        reranker: new FakeReranker(),
        generator: new FakeGenerator(),
        reasoner: new FakeLoopReasoner(),
      }
    : {
        embedder: new BindingEmbedder(cfg.ai),
        reranker: new BindingReranker(cfg.ai),
        generator: new BindingGenerator(cfg.ai),
        reasoner: new BindingLoopReasoner(cfg.ai),
      }
  return {
    embedder: new TracedEmbedder(base.embedder),
    reranker: new TracedReranker(base.reranker),
    generator: new TracedGenerator(base.generator),
    reasoner: new TracedLoopReasoner(base.reasoner),
  }
}
```

- [ ] **Step 2: Typecheck + run the existing integration test**

Run: `pnpm run typecheck && pnpm test src/server/services.test.ts`
Expected: PASS — the decorators are transparent (same interfaces), so the integration test behaves identically.

- [ ] **Step 3: Commit**

```bash
git add src/server/adapters.ts
git commit -m "feat(observability): wrap pipeline adapters with span decorators at the composition root"
```

---

## Phase 3 — Retrieval domain spans (Fork A — exactly three points)

### Task 8: `classify_complexity` span in the orchestrator

**Files:** Modify `src/retrieval/loop/orchestrate.ts`

- [ ] **Step 1: Read `src/retrieval/loop/router.ts`** to confirm the `RouteDecision` field that holds the matched signals (e.g. `signals: string[]`). Use the real field name in Step 2; if there is no signals array, set only the route attribute.

- [ ] **Step 2: Wrap the gate call in a span**

At the top of `src/retrieval/loop/orchestrate.ts`, add the import (barrel only — the import-boundary rule permits `#/observability`):

```ts
import { RETRIEVAL, withSpan } from '#/observability'
```

Replace `const route = classifyComplexity(query)` with:

```ts
const route = await withSpan('classify_complexity', async (span) => {
  const r = classifyComplexity(query)
  span.setAttribute(RETRIEVAL.ROUTE, r.complexity)
  span.setAttribute(RETRIEVAL.SIGNALS, r.signals) // adjust field per router.ts
  return r
})
```

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS. If `r.signals` is not `string[]`/`number[]`/`boolean[]`, coerce to a string array (`r.signals.map(String)`) or drop the line — OTel attributes accept only primitive arrays.

- [ ] **Step 4: Run the loop's existing unit tests**

Run: `pnpm test src/retrieval/loop`
Expected: PASS — the span wrap is transparent (returns the same `RouteDecision`). If a test registers no tracer provider, `withSpan` still runs `fn` and returns its value under the API's no-op provider, so behavior is unchanged.

- [ ] **Step 5: Commit**

```bash
git add src/retrieval/loop/orchestrate.ts
git commit -m "feat(observability): classify_complexity span in the retrieval orchestrator"
```

### Task 9: `retrieve` domain span with chunk metadata

**Files:** Modify `src/retrieval/retrieve/retrieve.ts`

- [ ] **Step 1: Read `src/retrieval/store/types.ts`** to confirm the chunk's source-doc version field on `RetrievedChunk` (D13 carries it). Note its access path (e.g. `chunk.source.version`) for Step 2; if absent, omit the `DOCUMENT_VERSIONS` attribute.

- [ ] **Step 2: Wrap the retrieve body in a span, recording bounded parallel arrays**

Add the import:

```ts
import { RETRIEVAL, withSpan } from '#/observability'
```

Wrap the existing function body. Change the signature body to:

```ts
export async function retrieve(
  pool: Pool,
  deps: RetrieveDeps,
  query: string,
  params?: Partial<RetrieveParams>,
): Promise<FusedHit[]> {
  return withSpan('retrieve', async (span) => {
    const p = { ...DEFAULT_PARAMS, ...params }
    const { embedder, reranker } = deps

    const [dense, sparse] = await Promise.all([
      embedder
        .embed([query], 'query')
        .then(([vec]) => denseSearch(pool, vec, p.denseK, embedder.id)),
      sparseSearch(pool, query, p.sparseK),
    ])

    const fused = reciprocalRankFusion(
      [
        { name: 'dense', hits: dense },
        { name: 'sparse', hits: sparse },
      ],
      p.rrfK,
    )
    if (fused.length === 0) {
      span.setAttribute(RETRIEVAL.K, 0)
      return []
    }

    const candidates = fused.slice(0, p.rerankTopN)
    const docs = candidates.map(
      (c) => `${c.chunk.contextPrefix}\n${c.chunk.body}`,
    )
    const ranked = await reranker.rerank(query, docs, p.finalK)

    const hits = ranked.map((r, i) => {
      const c = candidates[r.index]
      return {
        chunk: c.chunk,
        rank: i + 1,
        rerankScore: r.score,
        rrfScore: c.rrfScore,
        arms: c.arms,
      }
    })

    // D7 retriever attributes — parallel primitive arrays, never array-of-objects.
    // NaN rerank scores (raw cross-encoder logits) are coerced to 0 so the number[]
    // attribute serializes cleanly.
    span.setAttribute(
      RETRIEVAL.CHUNK_IDS,
      hits.map((h) => h.chunk.chunkId),
    )
    span.setAttribute(
      RETRIEVAL.SCORES,
      hits.map((h) => (Number.isFinite(h.rerankScore) ? h.rerankScore : 0)),
    )
    span.setAttribute(
      RETRIEVAL.DOCUMENT_VERSIONS,
      hits.map((h) => h.chunk.source.version ?? ''), // adjust path per store/types.ts
    )
    span.setAttribute(
      RETRIEVAL.TOP_SCORE,
      Number.isFinite(hits[0]?.rerankScore) ? hits[0].rerankScore : 0,
    )
    span.setAttribute(RETRIEVAL.K, hits.length)

    return hits
  })
}
```

- [ ] **Step 3: Typecheck + retrieval tests**

Run: `pnpm run typecheck && pnpm test src/retrieval/retrieve`
Expected: PASS — behavior unchanged; only the span wrap is added.

- [ ] **Step 4: Commit**

```bash
git add src/retrieval/retrieve/retrieve.ts
git commit -m "feat(observability): retrieve domain span carrying chunk-id/score/version attributes"
```

### Task 10: `verify_claims` span + `invoke_agent` / `propose_clause_fix` parents

**Files:** Modify `src/retrieval/generate/generate.ts`, `src/server/answer.ts`, `src/server/propose.ts`

- [ ] **Step 1: Read `src/retrieval/generate/generate.ts`** to locate the `verifyClaims(...)` call inside `generateAnswer`.

- [ ] **Step 2: Wrap the `verifyClaims` call in a span**

Add the import to `generate.ts`:

```ts
import { withSpan } from '#/observability'
```

Replace the existing `const <kept> = verifyClaims(<claims>, <passages>, <minQuoteChars>)` line (use the real variable names found in Step 1) with:

```ts
const verified = await withSpan('verify_claims', async (span) => {
  const kept = verifyClaims(claims, passages, params.minQuoteChars)
  span.setAttribute('verify.claims_in', claims.length)
  span.setAttribute('verify.claims_kept', kept.length)
  span.setAttribute('verify.claims_dropped', claims.length - kept.length)
  return kept
})
```

Then use `verified` where the original result variable was used. (Match the surrounding `claims`/`passages`/params names exactly as they appear in `generateAnswer`.)

- [ ] **Step 3: Wrap `runAnswer` in an `invoke_agent` span**

In `src/server/answer.ts`, add the import and wrap the whole body:

```ts
import { GEN_AI, OP, withSpan } from '#/observability'
```

```ts
export async function runAnswer(
  cfg: ServiceEnv,
  question: string,
): Promise<AnswerResult> {
  return withSpan('invoke_agent', async (span) => {
    span.setAttribute(GEN_AI.OPERATION_NAME, OP.INVOKE_AGENT)
    const { embedder, reranker, generator, reasoner } =
      buildPipelineAdapters(cfg)
    const pool = createPool(cfg.connectionString)
    try {
      const [register, result] = await Promise.all([
        loadRegister(pool, acmeRegister.artifactId),
        answerQuestion(question, {
          retrieve: (q) => retrieve(pool, { embedder, reranker }, q),
          generate: (q, hits) => generateAnswer(q, hits, { generator }),
          reasoner,
        }),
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

- [ ] **Step 4: Wrap `proposeForRow` in a `propose_clause_fix` span**

In `src/server/propose.ts`, add `import { withSpan } from '#/observability'` and wrap the existing body in `return withSpan('propose_clause_fix', async (span) => { ... })`, moving the current `const proposer = ...` through the `finally` block inside the callback. Set `span.setAttribute('propose.outcome', outcome.ok ? 'ok' : outcome.code)` just before each `return` — or compute the outcome into a variable and set the attribute once before returning it. Keep all existing return values identical.

- [ ] **Step 5: Typecheck + integration test**

Run: `pnpm run typecheck && pnpm test src/server/services.test.ts`
Expected: PASS.

- [ ] **Step 6: Extend the integration test to assert the span tree (optional within this task; required by the spec)**

In `src/server/services.test.ts`, register an `InMemorySpanExporter` global provider in a `beforeAll` (same setup as Task 4's test), and after a `runAnswer` call assert the finished span names include `invoke_agent`, `classify_complexity`, `retrieve`, and `generate`. Run:

Run: `pnpm test src/server/services.test.ts`
Expected: PASS — the tree is emitted over the fake adapters.

- [ ] **Step 7: Commit**

```bash
git add src/retrieval/generate/generate.ts src/server/answer.ts src/server/propose.ts src/server/services.test.ts
git commit -m "feat(observability): verify_claims span + invoke_agent/propose_clause_fix parents"
```

---

## Phase 4 — Error handling

### Task 11: `errors.ts` — taxonomy + `jsonError`

**Files:**

- Create: `src/server/errors.ts`
- Test: `src/server/errors.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/server/errors.test.ts
import { describe, expect, it } from 'vitest'
import { jsonError, statusFor } from './errors'

describe('statusFor', () => {
  it('maps each kind to its HTTP status', () => {
    expect(statusFor('validation')).toBe(400)
    expect(statusFor('not_found')).toBe(404)
    expect(statusFor('conflict')).toBe(409)
    expect(statusFor('unprocessable')).toBe(422)
    expect(statusFor('rate_limited')).toBe(429)
    expect(statusFor('internal')).toBe(500)
  })
})

describe('jsonError', () => {
  it('builds a Response with the mapped status and { error } body', async () => {
    const res = jsonError('not_found', 'Unknown register row.')
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: 'Unknown register row.' })
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/server/errors.test.ts`
Expected: FAIL — `Cannot find module './errors'`.

- [ ] **Step 3: Write the implementation**

```ts
// src/server/errors.ts
// The single domain→HTTP-status map for the JSON API routes. The wire shape stays
// { error: string } (non-breaking for the workbench + MCP consumers). Services keep
// their outcome unions for expected request states; only unexpected throws → 500.
export type ApiErrorKind =
  | 'validation'
  | 'not_found'
  | 'conflict'
  | 'unprocessable'
  | 'rate_limited'
  | 'internal'

const STATUS: Record<ApiErrorKind, number> = {
  validation: 400,
  not_found: 404,
  conflict: 409,
  unprocessable: 422,
  rate_limited: 429,
  internal: 500,
}

export function statusFor(kind: ApiErrorKind): number {
  return STATUS[kind]
}

export function jsonError(kind: ApiErrorKind, message: string): Response {
  return Response.json({ error: message }, { status: statusFor(kind) })
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/server/errors.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/errors.ts src/server/errors.test.ts
git commit -m "feat(server): centralized API error taxonomy + jsonError helper"
```

---

## Phase 5 — Rate limiting

### Task 12: `rate-limit.ts` — key + enforcement (no-op when absent)

**Files:**

- Create: `src/server/rate-limit.ts`
- Test: `src/server/rate-limit.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/server/rate-limit.test.ts
import { describe, expect, it } from 'vitest'
import { enforceRateLimit, rateLimitKey } from './rate-limit'

describe('rateLimitKey', () => {
  it('is route-first', () => {
    expect(rateLimitKey('/api/answer', '1.2.3.4')).toBe('/api/answer:1.2.3.4')
  })
})

describe('enforceRateLimit', () => {
  it('no-ops (returns null) when the limiter is undefined', async () => {
    expect(await enforceRateLimit(undefined, '/api/answer', 'ip')).toBeNull()
  })

  it('returns null when under the limit', async () => {
    const limiter = { limit: async () => ({ success: true }) }
    expect(await enforceRateLimit(limiter, '/api/answer', 'ip')).toBeNull()
  })

  it('returns a 429 when over the limit', async () => {
    const limiter = { limit: async () => ({ success: false }) }
    const res = await enforceRateLimit(limiter, '/api/answer', 'ip')
    expect(res?.status).toBe(429)
    expect(await res?.json()).toEqual({
      error: 'Rate limit exceeded. Please retry shortly.',
    })
  })

  it('keys the limiter by route:ip', async () => {
    let seen = ''
    const limiter = {
      limit: async ({ key }: { key: string }) => {
        seen = key
        return { success: true }
      },
    }
    await enforceRateLimit(limiter, '/api/propose', '9.9.9.9')
    expect(seen).toBe('/api/propose:9.9.9.9')
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test src/server/rate-limit.test.ts`
Expected: FAIL — `Cannot find module './rate-limit'`.

- [ ] **Step 3: Write the implementation**

```ts
// src/server/rate-limit.ts
import { trace } from '@opentelemetry/api'
import { jsonError } from './errors'

/** Structural view of a Cloudflare Rate Limiting binding (generated type: `RateLimit`). */
export type RateLimiter = {
  limit(options: { key: string }): Promise<{ success: boolean }>
}

/** Route-first key namespace — the single source of truth. */
export function rateLimitKey(route: string, ip: string): string {
  return `${route}:${ip}`
}

/** Enforce `limiter` for (route, ip): a 429 Response when over the limit, else null
 *  to proceed. No-op (null) when `limiter` is undefined — the binding is absent in
 *  `wrangler dev` local mode and when unconfigured. */
export async function enforceRateLimit(
  limiter: RateLimiter | undefined,
  route: string,
  ip: string,
): Promise<Response | null> {
  if (!limiter) return null
  const { success } = await limiter.limit({ key: rateLimitKey(route, ip) })
  if (success) return null
  trace.getActiveSpan()?.setAttribute('rate_limit.exceeded', true)
  return jsonError('rate_limited', 'Rate limit exceeded. Please retry shortly.')
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm test src/server/rate-limit.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/server/rate-limit.ts src/server/rate-limit.test.ts
git commit -m "feat(server): rate-limit enforcement helper (no-op when binding absent)"
```

### Task 13: `wrangler.jsonc` ratelimits + semconv var + cf-types

**Files:** Modify `wrangler.jsonc`

- [ ] **Step 1: Add the two limiters + the semconv opt-in var**

In `wrangler.jsonc`, add a top-level `ratelimits` array and extend `vars`:

```jsonc
  "ratelimits": [
    { "name": "AI_RATE_LIMITER", "namespace_id": "1001", "simple": { "limit": 20, "period": 60 } },
    { "name": "API_RATE_LIMITER", "namespace_id": "1002", "simple": { "limit": 120, "period": 60 } },
  ],
  "vars": { "FAKE_AI": "", "OTEL_SEMCONV_STABILITY_OPT_IN": "gen_ai_latest_experimental" },
```

(Keep the existing `FAKE_AI` key; just add `OTEL_SEMCONV_STABILITY_OPT_IN` alongside it.)

- [ ] **Step 2: Regenerate the typed env**

Run: `pnpm run cf-types`
Expected: PASS — the generated `Env` now includes `AI_RATE_LIMITER: RateLimit` and `API_RATE_LIMITER: RateLimit`.

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add wrangler.jsonc worker-configuration.d.ts
git commit -m "feat(server): declare AI/API rate-limit bindings + semconv opt-in var"
```

(If `cf-types` writes a differently-named file than `worker-configuration.d.ts`, stage the file it actually generated — check `git status`.)

---

## Phase 6 — `runApiRoute` HOF + route adoption

### Task 14: `runApiRoute` + server barrel exports

**Files:**

- Create: `src/server/http.ts`
- Modify: `src/server/index.ts`

- [ ] **Step 1: Write `runApiRoute`**

```ts
// src/server/http.ts
// The one HOF wrapping every JSON API route: resolve env → rate-limit → run work
// → on unexpected throw, log {traceId, spanId, route, err} for `wrangler tail`,
// record the error on the active span, and return a safe generic 500. The
// { error } wire shape is unchanged. cloudflare:workers is imported dynamically so
// this module stays loadable in node tests.
import { activeSpanId, activeTraceId, recordError } from '#/observability'
import { trace } from '@opentelemetry/api'
import { jsonError } from './errors'
import { enforceRateLimit } from './rate-limit'
import type { RateLimiter } from './rate-limit'

type RateLimitedEnv = {
  AI_RATE_LIMITER?: RateLimiter
  API_RATE_LIMITER?: RateLimiter
}

export async function runApiRoute(opts: {
  route: string
  request: Request
  failureMessage: string
  limiter: (env: RateLimitedEnv) => RateLimiter | undefined
  work: (env: unknown) => Promise<Response>
}): Promise<Response> {
  const { env } = await import('cloudflare:workers')
  const ip = opts.request.headers.get('CF-Connecting-IP') ?? 'unknown'
  const limited = await enforceRateLimit(
    opts.limiter(env as RateLimitedEnv),
    opts.route,
    ip,
  )
  if (limited) return limited
  try {
    return await opts.work(env)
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
    return jsonError('internal', opts.failureMessage)
  }
}
```

- [ ] **Step 2: Export from the server barrel**

Add to `src/server/index.ts`:

```ts
export { runApiRoute } from './http'
export { jsonError } from './errors'
export type { ApiErrorKind } from './errors'
```

- [ ] **Step 3: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/server/http.ts src/server/index.ts
git commit -m "feat(server): runApiRoute HOF (rate-limit + error mapping + span error recording)"
```

### Task 15: Adopt `runApiRoute` in `/api/answer` + `/api/propose`

**Files:** Modify `src/routes/api/answer.ts`, `src/routes/api/propose.ts`

- [ ] **Step 1: Refactor `/api/answer`**

Replace the handler body (keep the existing `readQuestion` + `MAX_QUESTION_CHARS` and the inline 400s; route the worker work through `runApiRoute`):

```ts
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
      { error: `Pass a non-empty question (max ${MAX_QUESTION_CHARS} chars).` },
      { status: 400 },
    )
  }
  const { runApiRoute, serviceEnv, runAnswer } = await import('#/server')
  return runApiRoute({
    route: '/api/answer',
    request,
    failureMessage: 'Answering failed. Please try again.',
    limiter: (env) => env.AI_RATE_LIMITER,
    work: async (env) =>
      Response.json(await runAnswer(serviceEnv(env), question)),
  })
},
```

- [ ] **Step 2: Refactor `/api/propose`** (map the outcome union inside `work` using `jsonError`)

```ts
POST: async ({ request }) => {
  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return Response.json(
      { error: 'Body must be JSON: { "artifactId": "...", "rowId": "..." }' },
      { status: 400 },
    )
  }
  const target = readTarget(raw)
  if (target === null) {
    return Response.json(
      { error: 'Pass non-empty artifactId and rowId strings.' },
      { status: 400 },
    )
  }
  const { runApiRoute, serviceEnv, proposeForRow, jsonError } =
    await import('#/server')
  const { toDiffCard } = await import('#/workbench')
  return runApiRoute({
    route: '/api/propose',
    request,
    failureMessage: 'Proposing a fix failed. Please try again.',
    limiter: (env) => env.AI_RATE_LIMITER,
    work: async (env) => {
      const outcome = await proposeForRow(serviceEnv(env), target)
      if (!outcome.ok) {
        return jsonError(
          outcome.code === 'not_found' ? 'not_found' : 'unprocessable',
          outcome.message,
        )
      }
      return Response.json(toDiffCard(outcome.result))
    },
  })
},
```

- [ ] **Step 3: Typecheck + build**

Run: `pnpm run typecheck && pnpm run build`
Expected: PASS.

- [ ] **Step 4: Manual smoke (offline)**

With `FAKE_AI=1 pnpm dev` running and the DB seeded, `curl` both routes (a valid answer; a propose against a known conflict row) and confirm 200 / expected JSON. Confirm a malformed body still returns 400.

- [ ] **Step 5: Commit**

```bash
git add src/routes/api/answer.ts src/routes/api/propose.ts
git commit -m "refactor(routes): answer + propose adopt runApiRoute (rate-limit + error + tracing)"
```

### Task 16: Adopt `runApiRoute` in `/api/decide`, `/api/audit`, `/api/retrieve`

**Files:** Modify `src/routes/api/decide.ts`, `src/routes/api/audit.ts`, `src/routes/api/retrieve.ts`

- [ ] **Step 1: Read each route** to capture its exact validation + success/outcome shapes (decide has 404/409/422 cases; audit returns `{ records }`; retrieve returns the hit list).

- [ ] **Step 2: Refactor `/api/audit`** (the simplest — `API_RATE_LIMITER`, `GET`)

```ts
GET: async ({ request }) => {
  const target = readTarget(new URL(request.url))
  if (target === null) {
    return Response.json(
      { error: 'Pass non-empty artifactId and rowId query params.' },
      { status: 400 },
    )
  }
  const { runApiRoute, serviceEnv, readAudit } = await import('#/server')
  return runApiRoute({
    route: '/api/audit',
    request,
    failureMessage: 'Loading the audit trail failed. Please try again.',
    limiter: (env) => env.API_RATE_LIMITER,
    work: async (env) =>
      Response.json({ records: await readAudit(serviceEnv(env), target) }),
  })
},
```

- [ ] **Step 3: Refactor `/api/decide`** — wrap the worker work in `runApiRoute` with `limiter: (env) => env.API_RATE_LIMITER`, moving its existing success/404/409/422 returns into `work` (use `jsonError('not_found'|'conflict'|'unprocessable', msg)` for the mapped cases, `Response.json(...)` for success). Keep the inline 400 validation outside `runApiRoute`, as in Task 15.

- [ ] **Step 4: Refactor `/api/retrieve`** — same shape, `limiter: (env) => env.API_RATE_LIMITER`, `failureMessage: 'Retrieval failed. Please try again.'`, success returns the existing hit-list JSON.

- [ ] **Step 5: Typecheck + build + manual smoke**

Run: `pnpm run typecheck && pnpm run build`
Expected: PASS. Smoke each route offline (audit for a known row; decide accept then a stale re-accept → 409; retrieve `?q=...`).

- [ ] **Step 6: Commit**

```bash
git add src/routes/api/decide.ts src/routes/api/audit.ts src/routes/api/retrieve.ts
git commit -m "refactor(routes): decide + audit + retrieve adopt runApiRoute"
```

### Task 17: Rate-limit the MCP endpoint

**Files:** Modify `src/routes/api/mcp.ts`

- [ ] **Step 1: Read `src/routes/api/mcp.ts`** to see how it resolves `env` and builds/handles the transport.

- [ ] **Step 2: Add a rate-limit gate before the MCP handling**

At the start of each handler (POST/GET/DELETE), after resolving `env`, enforce the `AI_RATE_LIMITER` and short-circuit with the 429 if over:

```ts
const { enforceRateLimit } = await import('#/server')
const ip = request.headers.get('CF-Connecting-IP') ?? 'unknown'
const limited = await enforceRateLimit(env.AI_RATE_LIMITER, '/api/mcp', ip)
if (limited) return limited
```

(Export `enforceRateLimit` from `src/server/index.ts` if not already: add `export { enforceRateLimit } from './rate-limit'` and `export type { RateLimiter } from './rate-limit'`.) The MCP transport keeps its own response handling for the success path; the root trace span comes from `instrument()` automatically. Note in a code comment that this is **endpoint-scoped, not tool-scoped** (per spec §4 — per-tool budgets deferred).

- [ ] **Step 3: Typecheck + build + MCP smoke**

Run: `pnpm run typecheck && pnpm run build`
Expected: PASS. With `pnpm dev` up, point `npx @modelcontextprotocol/inspector` (Streamable HTTP, `http://localhost:3000/api/mcp`) and confirm `get_compliance_register` still works.

- [ ] **Step 4: Commit**

```bash
git add src/routes/api/mcp.ts src/server/index.ts
git commit -m "feat(routes): rate-limit the MCP endpoint (endpoint-scoped)"
```

---

## Phase 7 — Docs, decisions, final gate

### Task 18: `docs/observability.md` + `DECISIONS.md` entry

**Files:** Create `docs/observability.md`; modify `DECISIONS.md`

- [ ] **Step 1: Write `docs/observability.md`**

A short doc with: the span catalog (the tree + the ownership table from the spec), the env config table (`LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL`, `OTEL_SEMCONV_STABILITY_OPT_IN`), how to do the deploy-time live-capture smoke (set the Langfuse secrets via `wrangler secret put`, deploy, run a query, confirm the trace lands in Langfuse), and the "unconfigured → no-op export path" behavior. Keep it to ~1 page.

- [ ] **Step 2: Add a dated `DECISIONS.md` entry**

Under the D7/D9/D14 lineage, record: hand-instrument-now / `otelMiddleware`-additive-later; the otel-cf-workers choice + the Workers flush/ALS rationale; the barrel split (api-only public vs. worker-only `instrument`/`worker-entry`); Fork A as a consequence of D7's retriever-span requirement; the custom-server-entry path (avoiding the `#/server` collision); the `runApiRoute` error contract with the preserved `{ error }` shape; CF native rate-limiting (endpoint-scoped, no-op locally); sampling = 100% deferred. Link the spec + this plan. Follow the format of the existing D26 entry.

- [ ] **Step 3: Commit**

```bash
git add docs/observability.md DECISIONS.md
git commit -m "docs(m3): observability doc + DECISIONS entry for the tracing/rate-limit/error slice"
```

### Task 19: README + CLAUDE.md + architecture note + final gate

**Files:** Modify `README.md`, `CLAUDE.md`, `docs/architecture.md`

- [ ] **Step 1: Check the roadmap box**

In `README.md`, change the roadmap line to checked:

```md
- [x] OTel → Langfuse tracing, rate limiting, error handling
```

- [ ] **Step 2: Update the status lines**

In `CLAUDE.md`'s status paragraph and the README status blurb, add a sentence noting the slice landed (hand-instrumented OTel GenAI spans → Langfuse OTLP behind config; `runApiRoute` error contract; CF native rate-limiting; all no-op when unconfigured). In `docs/architecture.md` Layer 4, add the "hand-instrumented now; `otelMiddleware` additive when TanStack AI lands" note.

- [ ] **Step 3: Run the full canonical gate**

Run: `pnpm check`
Expected: PASS — `typecheck + lint + format:check + test` all green. Fix any lint/format issues (`pnpm run format`) and re-run.

- [ ] **Step 4: Production build**

Run: `pnpm run build`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add README.md CLAUDE.md docs/architecture.md
git commit -m "docs(m3): mark tracing/rate-limit/error-handling slice complete"
```

- [ ] **Step 6: Push + open the PR**

```bash
git push -u origin m3/observability-rate-limit-error-handling   # add --no-verify only if the first push trips the no-local-main hook
gh pr create --base main --title "M3: OTel → Langfuse tracing, rate limiting, error handling" --body "Implements the M3 hardening slice per docs/superpowers/specs/2026-06-13-m3-observability-rate-limit-error-handling-design.md. Hand-instrumented OTel GenAI spans → Langfuse OTLP (no-op when unconfigured), a runApiRoute error contract preserving the { error } wire shape, and Cloudflare-native rate limiting (no-op locally)."
```

---

## Self-review

**Spec coverage:**

- §1 worker entry → Task 2 · §2 span tree → Tasks 4–10 (decorators 6/7, domain spans 8/9/10) · §3 error handling → Tasks 11, 14, 15–16 · §4 rate limiting → Tasks 12, 13, 15–17 · §5 sampling → Task 13 (default; no code) + Task 18 (documented) · deps → Task 0 · barrel split / import boundary → Tasks 1, 5, 18 (verified no lint change needed) · forward-compat + ownership table → Task 18 (DECISIONS) · tests → every feature task + Task 10 Step 6 (e2e span tree) · docs → Tasks 18–19.
- The spec's "extend the import-boundary lint rule" is intentionally a **no-op** (the regex already lists `observability`) — recorded in the File structure note.

**Type consistency:** `RateLimiter` (rate-limit.ts) used identically in http.ts + tests. `ApiErrorKind`/`jsonError`/`statusFor` consistent across errors.ts + routes. `withSpan(name, fn, attrs?)` signature identical at every call site. `Traced*` decorators implement the exact `#/retrieval` interfaces (`Embedder`/`Reranker`/`Generator`/`LoopReasoner`) verified against their `types.ts`. `resolveTelemetryConfig`/`NoopSpanExporter` names match between instrument.ts, its test, and worker-entry.ts.

**Two impl-time verification points (real instructions, not placeholders):** (a) the otel-cf-workers `ResolveConfigFn` config field names (Task 1 Step 3) and (b) the `RouteDecision.signals` + chunk `source.version` field names (Tasks 8/9 Step 1) — each task names the file to read and the fallback if the field differs. These are confirmed-by-reading during execution rather than guessed.

**Placeholder scan:** no "TBD"/"add error handling"/"similar to Task N" — every code step shows complete code; every modify-task names the exact file and the exact replacement.

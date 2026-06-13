import { context, ROOT_CONTEXT, trace } from '@opentelemetry/api'
import type { Context, ContextManager } from '@opentelemetry/api'
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base'
import { AsyncLocalStorage } from 'node:async_hooks'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { activeSpanId, activeTraceId, withSpan } from './span'

// Minimal AsyncLocalStorage-backed context manager so startActiveSpan
// propagates the active span through async fn callbacks (the default
// NoopContextManager does not cross async boundaries).
class AsyncLocalStorageContextManager implements ContextManager {
  private readonly _storage = new AsyncLocalStorage<Context>()

  active(): Context {
    return this._storage.getStore() ?? ROOT_CONTEXT
  }

  with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    ctx: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this._storage.run(
      ctx,
      fn.bind(thisArg as ThisParameterType<F>),
      ...args,
    )
  }

  bind<T>(_ctx: Context, target: T): T {
    return target
  }

  enable(): this {
    return this
  }

  disable(): this {
    return this
  }
}

const exporter = new InMemorySpanExporter()

beforeAll(() => {
  // Register a global provider so getTracer()/withSpan emit real, captured spans.
  const provider = new BasicTracerProvider({
    spanProcessors: [new SimpleSpanProcessor(exporter)],
  })
  trace.setGlobalTracerProvider(provider)
  // Also register an async-aware context manager so active span propagates
  // through async callbacks (the default NoopContextManager doesn't).
  context.setGlobalContextManager(new AsyncLocalStorageContextManager())
})
afterAll(() => {
  trace.disable()
  context.disable()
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

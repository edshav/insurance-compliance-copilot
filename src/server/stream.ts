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
        // The client may have already disconnected (errored controller) — a
        // best-effort terminal error; never let a gone client throw here.
        try {
          emit({ type: 'error', message: opts.failureMessage })
        } catch {
          // client gone — nothing to deliver the error to
        }
      } finally {
        // close is also unsafe on an already-errored/closed controller
        try {
          controller.close()
        } catch {
          // already closed or errored
        }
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

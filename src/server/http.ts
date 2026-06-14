// The one HOF wrapping every JSON API route: resolve env → rate-limit → run work
// → on unexpected throw, log {traceId, spanId, route, err} for `wrangler tail`,
// record the error on the active span, and return a safe generic 500. The
// { error } wire shape is unchanged. cloudflare:workers is imported dynamically so
// this module stays loadable in node tests.
import { activeSpanId, activeTraceId, recordError } from '#/observability'
import { trace } from '@opentelemetry/api'
import type { WorkerEnv } from './env'
import { classifyApiError, jsonError } from './errors'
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
  work: (env: WorkerEnv) => Promise<Response>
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
    return await opts.work(env as WorkerEnv)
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
    const { kind, message } = classifyApiError(err, opts.failureMessage)
    return jsonError(kind, message)
  }
}

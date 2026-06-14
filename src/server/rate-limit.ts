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

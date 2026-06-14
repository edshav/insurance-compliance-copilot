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
 *  recorded + the status set ERROR before rethrow — designed for failure paths,
 *  so any throw marks the span ERROR with no override. `fn` receives the span so
 *  it can set attributes once results are known (e.g. retrieval chunk ids); pass
 *  `attrs` to set attributes known up front at span creation. */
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

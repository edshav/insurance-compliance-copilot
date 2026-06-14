// The single domain→HTTP-status map for the JSON API routes. The wire shape stays
// { error: string } (non-breaking for the workbench + MCP consumers). Services keep
// their outcome unions for expected request states; only unexpected throws → 500.
export type ApiErrorKind =
  | 'validation'
  | 'not_found'
  | 'conflict'
  | 'unprocessable'
  | 'rate_limited'
  | 'unavailable'
  | 'internal'

const STATUS: Record<ApiErrorKind, number> = {
  validation: 400,
  not_found: 404,
  conflict: 409,
  unprocessable: 422,
  rate_limited: 429,
  unavailable: 503,
  internal: 500,
}

export function statusFor(kind: ApiErrorKind): number {
  return STATUS[kind]
}

export function jsonError(kind: ApiErrorKind, message: string): Response {
  return Response.json({ error: message }, { status: statusFor(kind) })
}

/**
 * Classify an unexpected thrown value into an `ApiErrorKind` + a safe client
 * message. Messages are fixed strings — no internal detail leaks to clients
 * (the real cause is already console.error'd in runApiRoute). The distinction
 * is retryable-transient (503 unavailable) vs not (500 internal).
 */
export function classifyApiError(
  err: unknown,
  fallbackMessage: string,
): { kind: ApiErrorKind; message: string } {
  const msg = err instanceof Error ? err.message : String(err)

  if (
    /timeout exceeded when trying to connect/i.test(msg) ||
    /Timed out while waiting for a message from the origin database/i.test(
      msg,
    ) ||
    /canceling statement due to statement timeout/i.test(msg) ||
    /Connection terminated/i.test(msg)
  ) {
    return {
      kind: 'unavailable',
      message:
        'The service is temporarily unavailable (database). Please try again in a moment.',
    }
  }

  if (/is not seeded/i.test(msg)) {
    return {
      kind: 'internal',
      message:
        'The service is not fully configured. Please contact the operator.',
    }
  }

  return { kind: 'internal', message: fallbackMessage }
}

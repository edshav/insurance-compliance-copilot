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

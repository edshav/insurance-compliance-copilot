// The Worker's server entry, overriding TanStack Start's default. The
// @cloudflare/vite-plugin drives the Worker entry from wrangler.jsonc's `main`
// field, so the override is wired there (main → ./src/observability/worker-entry.ts),
// NOT via the tanstackStart() `server.entry` plugin option — the cloudflare-plugin
// build path resolves its user-entry from `main` and bypasses that option.
// Rebuilds the same handler the default entry produces, then wraps it with
// otel-cf-workers' instrument() — which provides the root fetch span,
// AsyncLocalStorage context propagation, and waitUntil-based flush. Lives in
// src/observability/ (not src/server.ts, which would collide with the #/server
// domain alias) and imports instrument.ts via a relative path.
import { instrument } from '@microlabs/otel-cf-workers'
import {
  createStartHandler,
  defaultStreamHandler,
} from '@tanstack/react-start/server'
import { resolveTelemetryConfig } from './instrument'

const handler = { fetch: createStartHandler(defaultStreamHandler) }

export default instrument(handler, resolveTelemetryConfig)

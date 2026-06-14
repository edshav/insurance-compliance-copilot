// Worker-only telemetry bootstrap. NOT re-exported from index.ts: it pulls in
// otel-cf-workers + the OTLP exporter (workerd-only), which must never reach the
// node CLIs, the pipeline, or the client bundle. Only worker-entry.ts imports it.
import type {
  ExporterConfig,
  ResolveConfigFn,
  ServiceConfig,
} from '@microlabs/otel-cf-workers'
import { ExportResultCode } from '@opentelemetry/core'
import type { ExportResult } from '@opentelemetry/core'
import type { ReadableSpan, SpanExporter } from '@opentelemetry/sdk-trace-base'

const SERVICE_NAME = 'insurance-compliance-copilot'

// Langfuse OTLP ingestion protocol version (bump when Langfuse revs the OTLP endpoint).
const LANGFUSE_INGESTION_VERSION = '4'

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

/** The shape returned by resolveTelemetryConfig — always the exporter variant of
 *  TraceConfig so callers can read cfg.exporter without a union narrowing cast.
 *  Structurally assignable to TraceConfig (which is TraceConfigExporter |
 *  TraceConfigSpanProcessors), so it can be passed directly to instrument(). */
type TelemetryConfig = { exporter: ExporterConfig; service: ServiceConfig }

/** The otel-cf-workers config resolver. Configured → Langfuse OTLP; unconfigured
 *  → no-op export path. (Sampling left at the library default — see spec §Sampling.)
 *  The env + trigger parameters are typed broadly so the function remains assignable
 *  to ResolveConfigFn when passed to instrument() at the worker entry point.
 *  The function is wrapped in parentheses so the `satisfies` clause can follow the
 *  closing brace — a TypeScript parser requirement for arrow-function expressions. */
export const resolveTelemetryConfig = ((
  env: TelemetryEnv,
  _trigger: unknown,
): TelemetryConfig => {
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
        'x-langfuse-ingestion-version': LANGFUSE_INGESTION_VERSION,
      },
    },
    service: { name: SERVICE_NAME },
  }
}) satisfies ResolveConfigFn

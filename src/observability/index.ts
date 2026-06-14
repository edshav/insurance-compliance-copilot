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
export { GEN_AI, LOOP, OP, RERANK, RETRIEVAL, SEMCONV_VERSION } from './semconv'
export {
  TracedDiffProposer,
  TracedEmbedder,
  TracedGenerator,
  TracedLoopReasoner,
  TracedReranker,
} from './traced-adapters'

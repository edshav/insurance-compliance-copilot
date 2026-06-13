// src/observability/semconv.ts
// Pinned OpenTelemetry GenAI semantic-convention attribute keys. D7: the GenAI
// semconv is still experimental — pin the names in ONE place so a spec churn is a
// one-file edit, and set OTEL_SEMCONV_STABILITY_OPT_IN (wrangler.jsonc) to match.
export const SEMCONV_VERSION = '1.29.0' // the GenAI semconv snapshot we target

export const GEN_AI = {
  OPERATION_NAME: 'gen_ai.operation.name',
  SYSTEM: 'gen_ai.system',
  REQUEST_MODEL: 'gen_ai.request.model',
  USAGE_INPUT_TOKENS: 'gen_ai.usage.input_tokens',
  USAGE_OUTPUT_TOKENS: 'gen_ai.usage.output_tokens',
} as const

export const OP = {
  INVOKE_AGENT: 'invoke_agent',
  EMBEDDINGS: 'embeddings',
  RERANK: 'rerank',
  CHAT: 'chat',
} as const

// Custom retriever attributes (D7: chunk id / score / version). Values are
// PARALLEL PRIMITIVE ARRAYS — OTel attribute values cannot be arrays of objects.
export const RETRIEVAL = {
  CHUNK_IDS: 'retrieval.chunk_ids',
  SCORES: 'retrieval.scores',
  DOCUMENT_VERSIONS: 'retrieval.document_versions',
  TOP_SCORE: 'retrieval.top_score',
  K: 'retrieval.k',
  ROUTE: 'retrieval.route',
  SIGNALS: 'retrieval.signals',
} as const

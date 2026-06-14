// src/retrieval/events.ts
// User-facing pipeline progress events (the M3 streaming surface). A one-way
// PROJECTION of orchestration milestones that already exist as OTel spans —
// emitting a step never replaces a `withSpan(...)` (DECISIONS D28). Client-safe:
// a pure type module, imported `type`-only by #/workbench for the wire envelope.

/** One pipeline progress event. `generate` is a payload-less START marker (the
 *  long-pole LLM call begins); the meaningful finish numbers ride on `verify`,
 *  where `dropped` is the refuse-guard's trust signal. */
export type PipelineStep =
  | { type: 'route'; complexity: 'cheap' | 'complex'; signals: string[] }
  | { type: 'plan'; queries: number }
  | { type: 'retrieve'; round: number; found: number; total: number }
  | { type: 'assess'; sufficient: boolean; followups: number }
  | { type: 'generate' }
  | { type: 'verify'; kept: number; dropped: number }

/** The optional emitter threaded through the pipeline. Defaults to a no-op at
 *  every call site, so non-streaming consumers (JSON route, MCP) are untouched. */
export type StepEmitter = (step: PipelineStep) => void

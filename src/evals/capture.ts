import type { AgenticResult, GroundedAnswer } from '#/retrieval'
import type { BootstrapQuestion, CaptureMeta, CapturedTrace } from './schema'

/** Project the pipeline's grounded answer into the trace's answer shape.
 *  `answer.answer` (the answered text) is flattened to `text` so the trace has
 *  no `answer.answer` double-nesting. */
function projectAnswer(a: GroundedAnswer): CapturedTrace['answer'] {
  if (a.kind === 'refused') {
    return { kind: 'refused', reason: a.reason, detail: a.detail }
  }
  return { kind: 'answered', text: a.answer, claims: a.claims }
}

/**
 * Run each question through the injected pipeline `run` and project the result
 * into a CapturedTrace. A thrown `run` becomes an `error` trace (a finding in
 * its own right) and the batch continues — a partial capture is acceptable.
 */
export async function captureTraces(
  questions: BootstrapQuestion[],
  run: (query: string) => Promise<AgenticResult>,
  meta: CaptureMeta,
): Promise<CapturedTrace[]> {
  const traces: CapturedTrace[] = []
  for (const q of questions) {
    const base = {
      traceId: q.id,
      questionId: q.id,
      question: q.text,
      provenance: meta,
    }
    try {
      const r = await run(q.text)
      traces.push({
        ...base,
        // Spread the whole RouteDecision so a new router field flows through
        // without a hand-edit here; only `iterations` (loop-level) is added.
        route: { ...r.route, iterations: r.iterations },
        answer: projectAnswer(r.answer),
        passages: r.passages,
      })
    } catch (e) {
      traces.push({
        ...base,
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  return traces
}

export type TraceSummary = {
  total: number
  answered: number
  refused: number
  errored: number
  cheap: number
  complex: number
}

/** Bucket counts for the capture run's one-line summary. Every bucket is a
 *  direct filter — `cheap` is counted, not derived by subtracting complex +
 *  errored, so a new route bucket or an errored trace can never miscount it. */
export function summarizeTraces(traces: CapturedTrace[]): TraceSummary {
  const count = (pred: (t: CapturedTrace) => boolean) =>
    traces.filter(pred).length
  return {
    total: traces.length,
    answered: count((t) => t.answer?.kind === 'answered'),
    refused: count((t) => t.answer?.kind === 'refused'),
    errored: count((t) => t.error !== undefined),
    cheap: count((t) => t.route?.complexity === 'cheap'),
    complex: count((t) => t.route?.complexity === 'complex'),
  }
}

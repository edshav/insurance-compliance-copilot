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
        route: {
          complexity: r.route.complexity,
          signals: r.route.signals,
          iterations: r.iterations,
        },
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

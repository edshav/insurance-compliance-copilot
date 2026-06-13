import { z } from 'zod'

export const failureModeSchema = z.enum([
  'wrong-passage',
  'right-passage-wrong-citation',
  'hallucinated-subsection',
  'incomplete-answer',
  'should-have-refused',
  'over-refused',
  'other',
])
export type FailureMode = z.infer<typeof failureModeSchema>

export const questionCategorySchema = z.enum([
  'single-section',
  'multi-section',
  'no-answer',
  'register-clause',
])
export type QuestionCategory = z.infer<typeof questionCategorySchema>

export const bootstrapQuestionSchema = z.object({
  id: z.string().min(1),
  text: z.string().min(1),
  category: questionCategorySchema,
  // Each citation is a real section reference; an empty array is valid (a
  // no-answer / no-controlling-citation question), but a blank entry is not.
  targetCitations: z.array(z.string().min(1)),
  note: z.string().optional(),
})
export type BootstrapQuestion = z.infer<typeof bootstrapQuestionSchema>

export const captureMetaSchema = z.object({
  capturedAt: z.string().min(1),
  corpusCommit: z.string().min(1),
  adapters: z.object({
    embedder: z.string(),
    reranker: z.string(),
    generator: z.string(),
    loopReasoner: z.string(),
  }),
})
export type CaptureMeta = z.infer<typeof captureMetaSchema>

const routeSchema = z.object({
  complexity: z.enum(['cheap', 'complex']),
  signals: z.array(z.string()),
  iterations: z.number().int().nonnegative(),
})

const answerSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('answered'),
    text: z.string(),
    claims: z.array(
      z.object({
        text: z.string(),
        citation: z.string(),
        quote: z.string(),
        chunkId: z.string(),
      }),
    ),
  }),
  z.object({
    kind: z.literal('refused'),
    reason: z.enum([
      'no_retrieval',
      'below_relevance_floor',
      'model_refused',
      'no_verified_claims',
    ]),
    detail: z.string().optional(),
  }),
])

const passageSchema = z.object({
  chunkId: z.string(),
  citation: z.string(),
  heading: z.string().nullable(),
  text: z.string(),
  rerankScore: z.number(),
  sourceUrl: z.string(),
})

// A trace is EITHER ok OR failed — never both, never neither:
//   ok     → answer + route + passages, no error (an answered trace must be
//            grounded in at least one passage; a refusal may have none).
//   failed → error only, no route/answer/passages (a thrown pipeline is an
//            error, not a sentinel refusal, so the labeler reads failures as
//            failures — and carries no partial pipeline state).
// Enforced beyond the optional() fields so a hand-edited or projection-regressed
// trace can't slip through `loadTraces` as a clean datum.
export const capturedTraceSchema = z
  .object({
    traceId: z.string(),
    questionId: z.string(),
    question: z.string(),
    provenance: captureMetaSchema,
    route: routeSchema.optional(),
    answer: answerSchema.optional(),
    passages: z.array(passageSchema).optional(),
    error: z.string().optional(),
  })
  .superRefine((t, ctx) => {
    const failed = t.error !== undefined
    const ok = t.answer !== undefined
    if (failed === ok) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'a trace must be either ok (answer) or failed (error), not both/neither',
      })
      return
    }
    if (failed) {
      if (t.route !== undefined || t.passages !== undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'a failed (error) trace must not carry route or passages',
        })
      }
      return
    }
    if (t.route === undefined || t.passages === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'an ok (answer) trace must include route and passages',
      })
    }
    if (t.answer?.kind === 'answered' && (t.passages?.length ?? 0) === 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'an answered trace must be grounded in at least one passage',
      })
    }
  })
export type CapturedTrace = z.infer<typeof capturedTraceSchema>

export const severitySchema = z.enum(['low', 'medium', 'high'])

export const traceLabelSchema = z.object({
  traceId: z.string(),
  modes: z.array(failureModeSchema), // multi-label; [] = a correct trace
  severity: severitySchema,
  note: z.string(),
})
export type TraceLabel = z.infer<typeof traceLabelSchema>

export const labelsFileSchema = z.object({
  labeledAt: z.string(),
  labeler: z.literal('human'), // encodes error-analysis-first: no auto-judging
  capture: z.string(),
  labels: z.array(traceLabelSchema),
})
export type LabelsFile = z.infer<typeof labelsFileSchema>

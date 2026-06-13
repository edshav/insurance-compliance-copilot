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
  targetCitations: z.array(z.string()),
  note: z.string().optional(),
})
export type BootstrapQuestion = z.infer<typeof bootstrapQuestionSchema>

export const captureMetaSchema = z.object({
  capturedAt: z.string(),
  corpusCommit: z.string(),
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

// A trace is EITHER ok (answer+route+passages) OR failed (error) — never both,
// never neither. The refine keeps a thrown-pipeline trace honest (an error, not
// a sentinel refusal) so the labeler reads failures as failures.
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
  .refine((t) => (t.error === undefined) !== (t.answer === undefined), {
    message:
      'a trace must be either ok (answer) or failed (error), not both/neither',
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

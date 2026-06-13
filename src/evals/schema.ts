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

// ── Golden Q&A set + adversarial no-answer set (M3 slice 2) ──────────────────
// The answerable golden set's category reuses the bootstrap categories MINUS
// 'no-answer' (refusals live in the separate no-answer set/file).
export const goldenCategorySchema = z.enum([
  'single-section',
  'multi-section',
  'register-clause',
])
export type GoldenCategory = z.infer<typeof goldenCategorySchema>

// The provenance.report sentinel for items read straight from the enacted reg
// text (no external exam report). A shared const so the schema and the
// golden-checks gate compare against one spelling, not three hand-typed literals.
export const ENACTED_TEXT = 'enacted-text'

// A checkable regulatory fact the answer must state — the error-analysis payload
// made structural (e.g. acknowledgement = 15 days). Lets the NEXT slice's scorer
// assert "15 days" and reject "40 days" deterministically.
export const expectedFactSchema = z
  .object({
    key: z.string().min(1), // e.g. 'acknowledgement_days'
    value: z.union([z.number(), z.string().min(1)]),
    unit: z.string().min(1).optional(), // e.g. 'calendar days'
    citation: z.string().min(1), // MUST be one of the item's requiredCitations (enforced below)
  })
  .strict()
export type ExpectedFact = z.infer<typeof expectedFactSchema>

export const goldenItemSchema = z
  .object({
    id: z.string().min(1),
    question: z.string().min(1),
    expectedBehavior: z.literal('answer'),
    // An EXEMPLAR correct answer (LLM-judge + human-audit reference), NOT a
    // string-match target — the machine-checkable truth is expectedFacts +
    // requiredCitations.
    referenceAnswer: z.string().min(1),
    requiredCitations: z.array(z.string().min(1)).min(1),
    expectedFacts: z.array(expectedFactSchema).optional(),
    category: goldenCategorySchema,
    provenance: z
      .object({
        report: z.string().min(1), // a sources.json id, or ENACTED_TEXT when reg-text-only
        examUrl: z.url().optional(),
        page: z.number().int().positive().optional(),
        enactedText: z.array(z.string().min(1)).min(1), // corpus citation(s) the value was read from
      })
      .strict(),
    regressionOf: z.string().min(1).optional(), // FK to an error-analysis traceId
    note: z.string().optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    const req = new Set(item.requiredCitations)
    item.expectedFacts?.forEach((f, i) => {
      if (!req.has(f.citation)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `expectedFacts[${i}].citation "${f.citation}" must be one of requiredCitations`,
          path: ['expectedFacts', i, 'citation'],
        })
      }
    })
  })
export type GoldenItem = z.infer<typeof goldenItemSchema>

// .strict() so an accidental requiredCitations (or any stray field) is REJECTED:
// a no-answer item carries no citations by construction.
export const noAnswerItemSchema = z
  .object({
    id: z.string().min(1),
    question: z.string().min(1),
    expectedBehavior: z.literal('refuse'),
    refusalRationale: z.string().min(1),
    outOfScopeKind: z.enum([
      'other-state',
      'federal',
      'different-domain',
      'numeric-calc',
      'not-in-corpus',
    ]),
    provenance: z
      .object({
        report: z.string().min(1).optional(),
        examUrl: z.url().optional(),
      })
      .strict()
      .optional(),
    regressionOf: z.string().min(1).optional(),
    note: z.string().optional(),
  })
  .strict()
export type NoAnswerItem = z.infer<typeof noAnswerItemSchema>

// The non-item envelope, defined once so the factory schema and the GoldenSetFile
// type share a single source for these fields (only `items` stays hand-typed —
// a Zod-generics limitation). The wrapper mirrors labels.json's provenance
// discipline, but HONESTLY: curatedBy is the literal 'agent' (deterministic
// extraction), and humanAudited stays false until the deferred spot-check.
const goldenSetEnvelopeSchema = z.object({
  curatedAt: z.string().min(1),
  curatedBy: z.literal('agent'),
  humanAudited: z.boolean(),
  corpusCommit: z.string().min(1),
  sources: z.string().min(1), // pointer to sources.json (filename + corpusCommit)
})
// .strict() so a typo'd wrapper key (curatedby, humanAuited) is REJECTED, not
// silently dropped — matching noAnswerItemSchema's discipline.
export const goldenSetFileSchema = <T extends z.ZodTypeAny>(item: T) =>
  goldenSetEnvelopeSchema.extend({ items: z.array(item) }).strict()
export type GoldenSetFile<T> = z.infer<typeof goldenSetEnvelopeSchema> & {
  items: T[]
}

export const reportSourceSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  url: z.url(),
  retrievedDate: z.string().optional(),
  sha256: z.string().optional(), // filled by `eval:mine` after fetch
})
export type ReportSource = z.infer<typeof reportSourceSchema>

// A captured pipeline output for a golden / no-answer item — the unit the M3
// scorers consume. Reuses the trace's answer/passage/route shapes (real field
// names: answer.text). Distinct from CapturedTrace: no failed/error discipline
// (a golden capture run is expected to complete).
export const goldenOutputSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  answer: answerSchema,
  passages: z.array(passageSchema),
  route: routeSchema.optional(),
})
export type GoldenOutput = z.infer<typeof goldenOutputSchema>

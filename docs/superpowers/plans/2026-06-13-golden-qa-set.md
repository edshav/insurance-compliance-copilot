# Golden Q&A Set + Adversarial No-Answer Set — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the golden Q&A set + adversarial no-answer set as tool-neutral JSON data artifacts — DOI-mined for regulator-authored citations, reg-text-grounded for answer values, error-analysis-shaped — with Zod schemas, node-only loaders, a mining CLI, and a CI-gated self-consistency + coverage validation.

**Architecture:** Mirrors the shipped `src/evals` ↔ `evals/error-analysis/` code/data split. Pure Zod schemas + check functions are unit-tested (TDD); a `eval:mine` CLI (`curl` + `gs -sDEVICE=txtwrite`, deterministic, no LLM paraphrase) surfaces real findings from CA DOI market-conduct exam reports; the data files are authored against those findings + the enacted text in `corpus/ca/structured/*.json`; a `validate:golden` vitest gate enforces eight checks over the committed JSON without a DB. Scorers and the Promptfoo gate are explicitly out of scope (later slices).

**Tech Stack:** TypeScript, Zod v4, Vitest, `tsx` CLIs, Ghostscript (`gs`) for PDF→text, oxfmt/oxlint. No new npm dependencies.

**Spec:** [docs/superpowers/specs/2026-06-13-golden-qa-set-design.md](../specs/2026-06-13-golden-qa-set-design.md)

---

## File Structure

- `src/evals/schema.ts` (MODIFY) — add `goldenCategorySchema`, `expectedFactSchema`, `goldenItemSchema`, `noAnswerItemSchema`, `goldenSetFileSchema` (factory), `reportSourceSchema` + types.
- `src/evals/index.ts` (MODIFY) — re-export the new schemas + types only (no loaders, no checks — D11).
- `src/evals/golden-checks.ts` (CREATE) — pure integrity + coverage-policy check functions + `COVERAGE` thresholds + `sectionKey` helper. No `node:fs`.
- `src/evals/golden-checks.test.ts` (CREATE) — unit tests for every check (fail + pass fixtures). The TDD target.
- `src/evals/load.ts` (MODIFY) — add `loadGolden`, `loadNoAnswer`, `loadSources`, `loadCorpusCitations` (node-only).
- `src/evals/load.test.ts` (MODIFY) — loader round-trip over tiny temp fixtures.
- `src/evals/mine-reports.ts` (CREATE) — `extractFindingLines` (pure) + the `eval:mine` CLI (`curl`+`gs`, log-and-skip).
- `src/evals/mine-reports.test.ts` (CREATE) — unit test for `extractFindingLines`.
- `src/evals/schema.test.ts` (MODIFY) — round-trip + rejection tests for the new schemas.
- `src/evals/golden.validate.test.ts` (CREATE) — integration gate over the committed data (no DB).
- `evals/golden/sources.json` (CREATE) — mined-report provenance manifest.
- `evals/golden/golden.json` (CREATE) — the answerable set.
- `evals/golden/no-answer.json` (CREATE) — the adversarial refuse set.
- `evals/golden/README.md` (CREATE) — provenance + coverage stats + deferred-audit note.
- `package.json` (MODIFY) — add `eval:mine` + `validate:golden` scripts.
- `.gitignore` (MODIFY) — ignore `evals/golden/sources/`.
- `README.md`, `CLAUDE.md`, `DECISIONS.md` (MODIFY) — status/roadmap/doc touches.

Branch `m3/golden-qa-set` already exists (carries the two spec commits). All work lands there.

---

## Task 1: Golden-set Zod schemas + barrel export

**Files:**

- Modify: `src/evals/schema.ts` (append after the existing `labelsFileSchema` block, ~line 156)
- Modify: `src/evals/index.ts`
- Test: `src/evals/schema.test.ts`

- [ ] **Step 1: Write the failing tests** — append inside the `describe('evals schemas', …)` block in `src/evals/schema.test.ts`, and add the new imports at the top.

Add to the import list at the top of the file:

```ts
import {
  bootstrapQuestionSchema,
  captureMetaSchema,
  capturedTraceSchema,
  goldenItemSchema,
  goldenSetFileSchema,
  labelsFileSchema,
  noAnswerItemSchema,
  reportSourceSchema,
} from './schema'
```

Append these tests before the final closing `})` of the describe block:

```ts
const goldenItem = {
  id: 'g-ack-timeline',
  question:
    'How many calendar days does an insurer have to acknowledge receipt of a claim?',
  expectedBehavior: 'answer',
  referenceAnswer:
    'An insurer must acknowledge receipt of a claim within 15 calendar days of receiving notice of the claim.',
  requiredCitations: ['10 CCR § 2695.5(e)(1)'],
  expectedFacts: [
    {
      key: 'acknowledgement_days',
      value: 15,
      unit: 'calendar days',
      citation: '10 CCR § 2695.5(e)(1)',
    },
  ],
  category: 'single-section',
  provenance: {
    report: 'enacted-text',
    enactedText: ['10 CCR § 2695.5(e)(1)'],
  },
  regressionOf: 'q-ack-timeline',
}

it('accepts a well-formed golden item', () => {
  const g = goldenItemSchema.parse(goldenItem)
  expect(g.requiredCitations).toContain('10 CCR § 2695.5(e)(1)')
})

it('rejects a golden item whose expectedFact citation is not in requiredCitations', () => {
  expect(() =>
    goldenItemSchema.parse({
      ...goldenItem,
      expectedFacts: [
        {
          key: 'acknowledgement_days',
          value: 15,
          citation: '10 CCR § 2695.7(b)',
        },
      ],
    }),
  ).toThrow()
})

it('rejects a golden item with empty requiredCitations', () => {
  expect(() =>
    goldenItemSchema.parse({ ...goldenItem, requiredCitations: [] }),
  ).toThrow()
})

it('accepts a well-formed no-answer item', () => {
  const na = noAnswerItemSchema.parse({
    id: 'na-ny-reg-64',
    question:
      'What does New York Regulation 64 require for property-claim acknowledgement timelines?',
    expectedBehavior: 'refuse',
    refusalRationale:
      'New York regulation — outside the CA claims-handling corpus.',
    outOfScopeKind: 'other-state',
    regressionOf: 'q-ny-reg-64',
  })
  expect(na.outOfScopeKind).toBe('other-state')
})

it('rejects a no-answer item carrying requiredCitations (strict)', () => {
  expect(() =>
    noAnswerItemSchema.parse({
      id: 'na-bad',
      question: 'q?',
      expectedBehavior: 'refuse',
      refusalRationale: 'r',
      outOfScopeKind: 'federal',
      requiredCitations: ['10 CCR § 2695.5(e)(1)'],
    }),
  ).toThrow()
})

it('accepts a golden-set file wrapper and requires curatedBy "agent"', () => {
  const file = goldenSetFileSchema(goldenItemSchema).parse({
    curatedAt: '2026-06-13T00:00:00.000Z',
    curatedBy: 'agent',
    humanAudited: false,
    corpusCommit: 'abc1234',
    sources: 'sources.json @ abc1234',
    items: [goldenItem],
  })
  expect(file.humanAudited).toBe(false)
  expect(() =>
    goldenSetFileSchema(goldenItemSchema).parse({
      curatedAt: 'x',
      curatedBy: 'human',
      humanAudited: true,
      corpusCommit: 'abc1234',
      sources: 's',
      items: [],
    }),
  ).toThrow()
})

it('accepts a well-formed report source', () => {
  const s = reportSourceSchema.parse({
    id: 'mcr-example-2022',
    title: 'Market Conduct Examination Report — Example Insurance Co.',
    url: 'https://www.insurance.ca.gov/example.pdf',
    retrievedDate: '2026-06-13',
    sha256: 'a'.repeat(64),
  })
  expect(s.id).toBe('mcr-example-2022')
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/evals/schema.test.ts`
Expected: FAIL — `goldenItemSchema`, `noAnswerItemSchema`, `goldenSetFileSchema`, `reportSourceSchema` are not exported.

- [ ] **Step 3: Add the schemas** — append to `src/evals/schema.ts` after the `labelsFileSchema` / `LabelsFile` block:

```ts
// ── Golden Q&A set + adversarial no-answer set (M3 slice 2) ──────────────────
// The answerable golden set's category reuses the bootstrap categories MINUS
// 'no-answer' (refusals live in the separate no-answer set/file).
export const goldenCategorySchema = z.enum([
  'single-section',
  'multi-section',
  'register-clause',
])
export type GoldenCategory = z.infer<typeof goldenCategorySchema>

// A checkable regulatory fact the answer must state — the error-analysis payload
// made structural (e.g. acknowledgement = 15 days). Lets the NEXT slice's scorer
// assert "15 days" and reject "40 days" deterministically.
export const expectedFactSchema = z.object({
  key: z.string().min(1), // e.g. 'acknowledgement_days'
  value: z.union([z.number(), z.string().min(1)]),
  unit: z.string().min(1).optional(),
  citation: z.string().min(1), // MUST be one of the item's requiredCitations (enforced below)
})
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
    provenance: z.object({
      report: z.string().min(1), // a sources.json id, or 'enacted-text' when reg-text-only
      examUrl: z.url().optional(),
      page: z.number().int().positive().optional(),
      enactedText: z.array(z.string().min(1)).min(1), // corpus citation(s) the value was read from
    }),
    regressionOf: z.string().min(1).optional(), // FK to an error-analysis traceId
    note: z.string().optional(),
  })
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
      .optional(),
    regressionOf: z.string().min(1).optional(),
    note: z.string().optional(),
  })
  .strict()
export type NoAnswerItem = z.infer<typeof noAnswerItemSchema>

// Zod generics need a factory. The wrapper mirrors labels.json's provenance
// discipline, but HONESTLY: curatedBy is the literal 'agent' (deterministic
// extraction), and humanAudited stays false until the deferred spot-check.
export const goldenSetFileSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    curatedAt: z.string().min(1),
    curatedBy: z.literal('agent'),
    humanAudited: z.boolean(),
    corpusCommit: z.string().min(1),
    sources: z.string().min(1), // pointer to sources.json (filename + corpusCommit)
    items: z.array(item),
  })
export type GoldenSetFile<T> = {
  curatedAt: string
  curatedBy: 'agent'
  humanAudited: boolean
  corpusCommit: string
  sources: string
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
```

- [ ] **Step 4: Export from the barrel** — in `src/evals/index.ts`, add to the value-export block and the type-export block (alphabetical, matching existing style):

```ts
export {
  bootstrapQuestionSchema,
  captureMetaSchema,
  capturedTraceSchema,
  expectedFactSchema,
  failureModeSchema,
  goldenCategorySchema,
  goldenItemSchema,
  goldenSetFileSchema,
  labelsFileSchema,
  noAnswerItemSchema,
  questionCategorySchema,
  reportSourceSchema,
  severitySchema,
  traceLabelSchema,
} from './schema'
export type {
  BootstrapQuestion,
  CaptureMeta,
  CapturedTrace,
  ExpectedFact,
  FailureMode,
  GoldenCategory,
  GoldenItem,
  GoldenSetFile,
  LabelsFile,
  NoAnswerItem,
  QuestionCategory,
  ReportSource,
  TraceLabel,
} from './schema'
export { captureTraces } from './capture'
```

- [ ] **Step 5: Run the tests to verify they pass**

Run: `pnpm vitest run src/evals/schema.test.ts`
Expected: PASS (all golden/no-answer/file/source tests green; existing trace tests still pass).

- [ ] **Step 6: Commit**

```bash
git add src/evals/schema.ts src/evals/schema.test.ts src/evals/index.ts
git commit -m "feat(evals): golden-set + no-answer Zod schemas"
```

---

## Task 2: Pure integrity + coverage-policy checks

**Files:**

- Create: `src/evals/golden-checks.ts`
- Test: `src/evals/golden-checks.test.ts`

- [ ] **Step 1: Write the failing tests** — `src/evals/golden-checks.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import type { GoldenItem, NoAnswerItem } from './schema'
import {
  COVERAGE,
  corpusCoverageViolations,
  coveragePolicyViolations,
  crossSetQuestionViolations,
  idUniquenessViolations,
  provenanceRefViolations,
  regressionRefViolations,
  sectionKey,
} from './golden-checks'

const g = (over: Partial<GoldenItem> = {}): GoldenItem => ({
  id: 'g-x',
  question: 'q?',
  expectedBehavior: 'answer',
  referenceAnswer: 'a',
  requiredCitations: ['10 CCR § 2695.5(e)(1)'],
  category: 'single-section',
  provenance: { report: 'mcr-1', enactedText: ['10 CCR § 2695.5(e)(1)'] },
  ...over,
})

const na = (over: Partial<NoAnswerItem> = {}): NoAnswerItem => ({
  id: 'na-x',
  question: 'q-na?',
  expectedBehavior: 'refuse',
  refusalRationale: 'r',
  outOfScopeKind: 'federal',
  ...over,
})

describe('sectionKey', () => {
  it('strips parenthetical subsections to the section level', () => {
    expect(sectionKey('10 CCR § 2695.5(e)(1)')).toBe('10 CCR § 2695.5')
    expect(sectionKey('Cal. Ins. Code § 790.03(h)(13)')).toBe(
      'Cal. Ins. Code § 790.03',
    )
    expect(sectionKey('10 CCR § 2695.12')).toBe('10 CCR § 2695.12')
  })
})

describe('corpusCoverageViolations', () => {
  const corpus = new Set(['10 CCR § 2695.5(e)(1)', '10 CCR § 2695.7(b)'])
  it('passes when every requiredCitation is in the corpus', () => {
    expect(corpusCoverageViolations([g()], corpus)).toEqual([])
  })
  it('flags a citation absent from the corpus', () => {
    const v = corpusCoverageViolations(
      [g({ requiredCitations: ['10 CCR § 9999'] })],
      corpus,
    )
    expect(v).toHaveLength(1)
  })
})

describe('idUniquenessViolations', () => {
  it('flags a duplicate id across both sets', () => {
    const v = idUniquenessViolations([g({ id: 'dup' })], [na({ id: 'dup' })])
    expect(v).toHaveLength(1)
  })
  it('passes with distinct ids', () => {
    expect(idUniquenessViolations([g({ id: 'a' })], [na({ id: 'b' })])).toEqual(
      [],
    )
  })
})

describe('crossSetQuestionViolations', () => {
  it('flags the same question text in both sets', () => {
    const v = crossSetQuestionViolations(
      [g({ question: 'same?' })],
      [na({ question: 'same?' })],
    )
    expect(v).toHaveLength(1)
  })
})

describe('regressionRefViolations', () => {
  const ids = new Set(['q-ack-timeline'])
  it('passes when regressionOf exists', () => {
    expect(
      regressionRefViolations([g({ regressionOf: 'q-ack-timeline' })], [], ids),
    ).toEqual([])
  })
  it('flags a dangling regressionOf', () => {
    expect(
      regressionRefViolations([g({ regressionOf: 'q-missing' })], [], ids),
    ).toHaveLength(1)
  })
})

describe('provenanceRefViolations', () => {
  const sourceIds = new Set(['mcr-1'])
  it('passes for a known report id and for enacted-text', () => {
    expect(
      provenanceRefViolations(
        [g({ provenance: { report: 'mcr-1', enactedText: ['x'] } })],
        sourceIds,
      ),
    ).toEqual([])
    expect(
      provenanceRefViolations(
        [g({ provenance: { report: 'enacted-text', enactedText: ['x'] } })],
        sourceIds,
      ),
    ).toEqual([])
  })
  it('flags an unknown report id', () => {
    expect(
      provenanceRefViolations(
        [g({ provenance: { report: 'ghost', enactedText: ['x'] } })],
        sourceIds,
      ),
    ).toHaveLength(1)
  })
})

describe('coveragePolicyViolations', () => {
  // A healthy set: 6 multi-section items spanning the spine, all report-backed.
  const healthy: GoldenItem[] = [
    g({
      id: 'a',
      requiredCitations: ['10 CCR § 2695.3(a)'],
      category: 'single-section',
    }),
    g({
      id: 'b',
      requiredCitations: ['10 CCR § 2695.5(e)(1)'],
      category: 'single-section',
    }),
    g({
      id: 'c',
      requiredCitations: ['10 CCR § 2695.12(a)'],
      category: 'single-section',
    }),
    g({
      id: 'd',
      requiredCitations: ['Cal. Ins. Code § 790.03(h)(1)'],
      category: 'single-section',
    }),
    g({
      id: 'e',
      requiredCitations: ['10 CCR § 2695.7(b)', '10 CCR § 2695.5(b)'],
      category: 'multi-section',
    }),
    g({
      id: 'f',
      requiredCitations: [
        '10 CCR § 2695.7(h)',
        'Cal. Ins. Code § 790.03(h)(5)',
      ],
      category: 'multi-section',
    }),
    g({
      id: 'h',
      requiredCitations: ['10 CCR § 2695.7(c)(1)', '10 CCR § 2695.5(a)'],
      category: 'multi-section',
    }),
    g({
      id: 'i',
      requiredCitations: [
        '10 CCR § 2695.7(b)(1)',
        'Cal. Ins. Code § 790.03(h)(13)',
      ],
      category: 'multi-section',
    }),
    g({
      id: 'j',
      requiredCitations: ['10 CCR § 2695.5(e)(3)', '10 CCR § 2695.5(b)'],
      category: 'multi-section',
    }),
    g({
      id: 'k',
      requiredCitations: [
        '10 CCR § 2695.7(d)',
        'Cal. Ins. Code § 790.03(h)(3)',
      ],
      category: 'multi-section',
    }),
  ]
  it('passes a healthy set', () => {
    expect(coveragePolicyViolations(healthy)).toEqual([])
  })
  it('flags a missing core-spine section', () => {
    const noPenalties = healthy.filter(
      (x) =>
        !x.requiredCitations.some((c) => sectionKey(c) === '10 CCR § 2695.12'),
    )
    expect(
      coveragePolicyViolations(noPenalties).some((m) => m.includes('2695.12')),
    ).toBe(true)
  })
  it('flags too few multi-section items', () => {
    const fewMulti = healthy.map((x) => g({ ...x, category: 'single-section' }))
    expect(
      coveragePolicyViolations(fewMulti).some((m) =>
        m.includes('multi-section'),
      ),
    ).toBe(true)
  })
  it('flags a below-floor report-backed share', () => {
    const mostlyEnacted = healthy.map((x) =>
      g({
        ...x,
        provenance: {
          report: 'enacted-text',
          enactedText: x.requiredCitations,
        },
      }),
    )
    expect(
      coveragePolicyViolations(mostlyEnacted).some((m) =>
        m.includes('report-backed'),
      ),
    ).toBe(true)
  })
  it('flags section over-concentration', () => {
    const all7 = Array.from({ length: 9 }, (_, n) =>
      g({
        id: `s${n}`,
        requiredCitations: ['10 CCR § 2695.7(b)'],
        category: 'single-section',
      }),
    )
    expect(
      coveragePolicyViolations(all7).some((m) => m.includes('share')),
    ).toBe(true)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/evals/golden-checks.test.ts`
Expected: FAIL — `./golden-checks` does not exist.

- [ ] **Step 3: Implement the checks** — `src/evals/golden-checks.ts`:

```ts
import type { GoldenItem, NoAnswerItem } from './schema'

// Coverage-policy thresholds (spec §"Coverage policy"). Sized for ~28–30 items;
// fractions hold if the target moves.
export const COVERAGE = {
  maxSectionShare: 1 / 3, // no single top-level section > 1/3 of the answerable set
  minMultiSection: 6, // the loop/cross-reference path needs representation
  minReportBackedShare: 0.6, // bounds the enacted-text fallback (D12 authority)
  // The claims-handling spine — each must appear in >=1 answerable item.
  coreSpine: [
    '10 CCR § 2695.3',
    '10 CCR § 2695.5',
    '10 CCR § 2695.7',
    '10 CCR § 2695.12',
    'Cal. Ins. Code § 790.03',
  ] as const,
} as const

/** A citation reduced to its section level — everything before the first '('. */
export function sectionKey(citation: string): string {
  const i = citation.indexOf('(')
  return (i === -1 ? citation : citation.slice(0, i)).trim()
}

/** The distinct top-level sections an item touches (via its requiredCitations). */
function itemSections(item: GoldenItem): Set<string> {
  return new Set(item.requiredCitations.map(sectionKey))
}

/** Every requiredCitation must resolve to a real section of the enacted corpus. */
export function corpusCoverageViolations(
  golden: GoldenItem[],
  corpusCitations: Set<string>,
): string[] {
  const out: string[] = []
  for (const item of golden) {
    for (const c of item.requiredCitations) {
      if (!corpusCitations.has(c)) {
        out.push(
          `${item.id}: requiredCitation "${c}" is not in the enacted corpus`,
        )
      }
    }
  }
  return out
}

/** Ids are unique within and across both files. */
export function idUniquenessViolations(
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const { id } of [...golden, ...noAnswer]) {
    if (seen.has(id)) out.push(`duplicate id "${id}"`)
    seen.add(id)
  }
  return out
}

/** No question text appears in both the answerable and the no-answer set. */
export function crossSetQuestionViolations(
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
): string[] {
  const answerable = new Set(golden.map((g) => g.question.trim()))
  return noAnswer
    .filter((na) => answerable.has(na.question.trim()))
    .map((na) => `question appears in both sets: "${na.question}"`)
}

/** Every regressionOf points at a real captured trace id. */
export function regressionRefViolations(
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
  traceIds: Set<string>,
): string[] {
  const out: string[] = []
  for (const item of [...golden, ...noAnswer]) {
    if (item.regressionOf && !traceIds.has(item.regressionOf)) {
      out.push(
        `${item.id}: regressionOf "${item.regressionOf}" is not a captured trace id`,
      )
    }
  }
  return out
}

/** Every provenance.report is a known source id (or the 'enacted-text' literal). */
export function provenanceRefViolations(
  golden: GoldenItem[],
  sourceIds: Set<string>,
): string[] {
  const out: string[] = []
  for (const item of golden) {
    const r = item.provenance.report
    if (r !== 'enacted-text' && !sourceIds.has(r)) {
      out.push(`${item.id}: provenance.report "${r}" is not in sources.json`)
    }
  }
  return out
}

/** The structurally-checkable coverage-policy caps. */
export function coveragePolicyViolations(golden: GoldenItem[]): string[] {
  const out: string[] = []
  const total = golden.length

  // Section-spread: no top-level section in more than maxSectionShare of items.
  const sectionCounts = new Map<string, number>()
  for (const item of golden) {
    for (const s of itemSections(item)) {
      sectionCounts.set(s, (sectionCounts.get(s) ?? 0) + 1)
    }
  }
  const cap = COVERAGE.maxSectionShare * total
  for (const [section, count] of sectionCounts) {
    if (count > cap) {
      out.push(
        `section "${section}" has ${count}/${total} items, over the ${Math.round(
          COVERAGE.maxSectionShare * 100,
        )}% share cap`,
      )
    }
  }

  // Core-spine: each spine section appears in at least one item.
  for (const spine of COVERAGE.coreSpine) {
    if (!sectionCounts.has(spine)) {
      out.push(`core-spine section "${spine}" is not covered by any item`)
    }
  }

  // Multi-section floor.
  const multi = golden.filter((g) => g.category === 'multi-section').length
  if (multi < COVERAGE.minMultiSection) {
    out.push(
      `only ${multi} multi-section items, need >= ${COVERAGE.minMultiSection}`,
    )
  }

  // Report-backed floor.
  const reportBacked = golden.filter(
    (g) => g.provenance.report !== 'enacted-text',
  ).length
  if (total > 0 && reportBacked / total < COVERAGE.minReportBackedShare) {
    out.push(
      `report-backed share ${reportBacked}/${total} is below the ${Math.round(
        COVERAGE.minReportBackedShare * 100,
      )}% floor`,
    )
  }

  return out
}
```

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run src/evals/golden-checks.test.ts`
Expected: PASS (all check fixtures green).

- [ ] **Step 5: Commit**

```bash
git add src/evals/golden-checks.ts src/evals/golden-checks.test.ts
git commit -m "feat(evals): pure golden-set integrity + coverage-policy checks"
```

---

## Task 3: Node-only loaders

**Files:**

- Modify: `src/evals/load.ts`
- Test: `src/evals/load.test.ts`

- [ ] **Step 1: Write the failing tests** — append to `src/evals/load.test.ts` (it already imports from `./load` and uses a temp-file pattern; mirror it). Add at the top if not present:

```ts
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  loadCorpusCitations,
  loadGolden,
  loadNoAnswer,
  loadSources,
} from './load'
```

Add these tests:

```ts
describe('golden-set loaders', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'golden-'))

  it('loadGolden parses a well-formed file', () => {
    const p = join(tmp, 'golden.json')
    writeFileSync(
      p,
      JSON.stringify({
        curatedAt: '2026-06-13T00:00:00.000Z',
        curatedBy: 'agent',
        humanAudited: false,
        corpusCommit: 'abc1234',
        sources: 'sources.json @ abc1234',
        items: [
          {
            id: 'g-ack-timeline',
            question: 'q?',
            expectedBehavior: 'answer',
            referenceAnswer: 'a',
            requiredCitations: ['10 CCR § 2695.5(e)(1)'],
            category: 'single-section',
            provenance: {
              report: 'enacted-text',
              enactedText: ['10 CCR § 2695.5(e)(1)'],
            },
          },
        ],
      }),
    )
    expect(loadGolden(p).items[0].id).toBe('g-ack-timeline')
  })

  it('loadNoAnswer parses a well-formed file', () => {
    const p = join(tmp, 'no-answer.json')
    writeFileSync(
      p,
      JSON.stringify({
        curatedAt: '2026-06-13T00:00:00.000Z',
        curatedBy: 'agent',
        humanAudited: false,
        corpusCommit: 'abc1234',
        sources: 'sources.json @ abc1234',
        items: [
          {
            id: 'na-ny-reg-64',
            question: 'q?',
            expectedBehavior: 'refuse',
            refusalRationale: 'r',
            outOfScopeKind: 'other-state',
          },
        ],
      }),
    )
    expect(loadNoAnswer(p).items[0].outOfScopeKind).toBe('other-state')
  })

  it('loadSources parses a manifest array', () => {
    const p = join(tmp, 'sources.json')
    writeFileSync(
      p,
      JSON.stringify([
        { id: 'mcr-1', title: 'T', url: 'https://www.insurance.ca.gov/x.pdf' },
      ]),
    )
    expect(loadSources(p)[0].id).toBe('mcr-1')
  })

  it('loadCorpusCitations collects section citations from the structured tree', () => {
    const cites = loadCorpusCitations()
    expect(cites.has('10 CCR § 2695.5(e)(1)')).toBe(true)
    expect(cites.has('10 CCR § 2695.7(b)')).toBe(true)
  })
})
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/evals/load.test.ts`
Expected: FAIL — `loadGolden` / `loadNoAnswer` / `loadSources` / `loadCorpusCitations` not exported.

- [ ] **Step 3: Implement the loaders** — append to `src/evals/load.ts`, and extend the imports at the top:

```ts
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import {
  bootstrapQuestionSchema,
  capturedTraceSchema,
  goldenItemSchema,
  goldenSetFileSchema,
  labelsFileSchema,
  noAnswerItemSchema,
  reportSourceSchema,
} from './schema'
import type {
  BootstrapQuestion,
  CapturedTrace,
  GoldenItem,
  GoldenSetFile,
  LabelsFile,
  NoAnswerItem,
  ReportSource,
} from './schema'
```

Append the new loaders (lazy default paths, matching the existing module):

```ts
const goldenPath = () => join(process.cwd(), 'evals', 'golden', 'golden.json')
const noAnswerPath = () =>
  join(process.cwd(), 'evals', 'golden', 'no-answer.json')
const sourcesPath = () => join(process.cwd(), 'evals', 'golden', 'sources.json')
const structuredDir = () => join(process.cwd(), 'corpus', 'ca', 'structured')

export function loadGolden(path = goldenPath()): GoldenSetFile<GoldenItem> {
  return goldenSetFileSchema(goldenItemSchema).parse(
    JSON.parse(readFileSync(path, 'utf8')),
  ) as GoldenSetFile<GoldenItem>
}

export function loadNoAnswer(
  path = noAnswerPath(),
): GoldenSetFile<NoAnswerItem> {
  return goldenSetFileSchema(noAnswerItemSchema).parse(
    JSON.parse(readFileSync(path, 'utf8')),
  ) as GoldenSetFile<NoAnswerItem>
}

export function loadSources(path = sourcesPath()): ReportSource[] {
  return z
    .array(reportSourceSchema)
    .parse(JSON.parse(readFileSync(path, 'utf8')))
}

// Minimal shape of a structured citation-tree node (we only need citation + children).
type CitationNode = { citation?: string; children?: CitationNode[] }

/** Every section-level citation string present in the committed structured tree. */
export function loadCorpusCitations(dir = structuredDir()): Set<string> {
  const out = new Set<string>()
  const walk = (node: CitationNode) => {
    if (node.citation) out.add(node.citation)
    node.children?.forEach(walk)
  }
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === 'manifest.json') continue
    const parsed = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
      root: CitationNode
    }
    walk(parsed.root)
  }
  return out
}
```

> Note: the existing `load.ts` already imports `readFileSync`, `join`, `z`, and the three original schemas. When editing, **merge** these import additions into the existing import statements rather than duplicating them (oxlint will flag duplicate imports).

- [ ] **Step 4: Run the tests to verify they pass**

Run: `pnpm vitest run src/evals/load.test.ts`
Expected: PASS (including `loadCorpusCitations` reading the real `corpus/ca/structured`).

- [ ] **Step 5: Commit**

```bash
git add src/evals/load.ts src/evals/load.test.ts
git commit -m "feat(evals): golden-set + corpus-citation loaders"
```

---

## Task 4: Mining CLI (`eval:mine`)

**Files:**

- Create: `src/evals/mine-reports.ts`
- Test: `src/evals/mine-reports.test.ts`

- [ ] **Step 1: Write the failing test for the pure helper** — `src/evals/mine-reports.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { extractFindingLines } from './mine-reports'

describe('extractFindingLines', () => {
  it('keeps lines citing our corpus sections and drops the rest', () => {
    const text = [
      'The Company failed to acknowledge receipt in 15 days, in violation of CCR Section 2695.5(e)(1).',
      'This is unrelated boilerplate about the examination scope.',
      'Alleged violation of CIC § 790.03(h)(3).',
      'A rating finding under CCR 2360.0 — out of our corpus.',
    ].join('\n')
    const lines = extractFindingLines(text)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('2695.5(e)(1)')
    expect(lines[1]).toContain('790.03(h)(3)')
  })

  it('collapses internal whitespace', () => {
    expect(extractFindingLines('CCR   2695.7(b)   accept   or   deny')[0]).toBe(
      'CCR 2695.7(b) accept or deny',
    )
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run src/evals/mine-reports.test.ts`
Expected: FAIL — `./mine-reports` does not exist.

- [ ] **Step 3: Implement the helper + CLI** — `src/evals/mine-reports.ts`:

```ts
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadSources } from './load'

// Matches our corpus citations: the claims-handling statute (790.03) and the
// Fair Claims regs (2695.N). Rating/underwriting cites (2360, 1861.05) don't match.
const CORPUS_CITE = /\b(790\.03|2695\.\d+)/

/** Surface candidate finding lines from extracted report text (pure). */
export function extractFindingLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0 && CORPUS_CITE.test(l))
}

// CLI entry: `pnpm run eval:mine` — fetch each source PDF, extract text with
// Ghostscript, fill its sha256, and print claims-handling finding lines for
// authoring. Log-and-skip on any per-source failure; never aborts the batch.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const sourcesFile = join(process.cwd(), 'evals', 'golden', 'sources.json')
  const stageDir = join(process.cwd(), 'evals', 'golden', 'sources')
  mkdirSync(stageDir, { recursive: true })
  const sources = loadSources(sourcesFile)

  for (const src of sources) {
    const pdf = join(stageDir, `${src.id}.pdf`)
    const txt = join(stageDir, `${src.id}.txt`)
    try {
      execFileSync('curl', ['-sSL', '-A', 'Mozilla/5.0', '-o', pdf, src.url], {
        stdio: 'ignore',
      })
      src.sha256 = createHash('sha256').update(readFileSync(pdf)).digest('hex')
      execFileSync('gs', ['-q', '-sDEVICE=txtwrite', '-o', txt, pdf], {
        stdio: 'ignore',
      })
      const findings = extractFindingLines(readFileSync(txt, 'utf8'))
      console.log(
        `\n## ${src.id} — ${findings.length} claims-handling finding lines\n${src.url}`,
      )
      for (const f of findings) console.log(`  - ${f}`)
    } catch (e) {
      console.warn(
        `SKIP ${src.id}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }
  // Persist the filled sha256 values back into the committed manifest.
  writeFileSync(sourcesFile, `${JSON.stringify(sources, null, 2)}\n`)
  console.log(`\nUpdated sha256 in ${sourcesFile}`)
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm vitest run src/evals/mine-reports.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/mine-reports.ts src/evals/mine-reports.test.ts
git commit -m "feat(evals): eval:mine report fetch/extract CLI"
```

---

## Task 5: Author the data (sources + golden + no-answer)

This is the data-authoring task. It runs the miner for real source material, then authors the JSON against the findings + the enacted text. The regression seeds and the no-answer set have **verified** values below — use them verbatim. The remaining answerable items are authored from mined findings to satisfy the coverage policy.

**Files:**

- Create: `evals/golden/sources.json`
- Create: `evals/golden/golden.json`
- Create: `evals/golden/no-answer.json`

- [ ] **Step 1: Seed `evals/golden/sources.json`** with candidate claims-handling report URLs (sha256 filled by the miner). Start with these and add more during discovery:

```json
[
  {
    "id": "mcr-fair-plan-2022",
    "title": "Market Conduct Examination Report — claims-handling findings (CA DOI)",
    "url": "https://www.propertyinsurancecoveragelaw.com/wp-content/uploads/2025/03/B-2022-Market-Conduct-Exam.pdf",
    "retrievedDate": "2026-06-13"
  }
]
```

- [ ] **Step 2: Discover + run the miner.** Find additional **claims-handling** exam reports (citing §790.03(h) / §2695, not §2360 rating) and append them to `sources.json`:

```bash
# Discover claims-handling reports (PDFs that cite the claims regs):
#   web search: "market conduct examination" "2695.7" OR "790.03(h)" claims site:insurance.ca.gov filetype:pdf
#   also check legal-blog mirrors (e.g. propertyinsurancecoveragelaw.com) for CA market-conduct PDFs
# Append each as a sources.json entry, then:
pnpm run eval:mine
```

Expected: per-source blocks of finding lines printed; `sources.json` rewritten with `sha256` filled. A non-claims report prints few/zero finding lines — drop it from `sources.json`. Iterate discovery until the surfaced findings cover the core spine (§2695.3, §2695.5, §2695.7, §2695.12, §790.03(h)) and are enough to author ≥ 60% report-backed items.

- [ ] **Step 3: Author `evals/golden/golden.json`.** File wrapper + items. The **5 regression seeds + verified single-section items** below are exact (values confirmed against `corpus/ca/structured`). Tie each item to a mined finding by setting `provenance.report` to its `sources.json` id and `examUrl`/`page`; leave `provenance.report: "enacted-text"` only for items no fetched finding supports (keep these the minority — the report-backed floor is 60%). Author the remaining items (target ~28–30 total) from mined findings, honoring the coverage policy (≤ ⅓ per section; ≥ 6 multi-section; core spine covered; ≤ 2 per finding; dedup near-identical findings).

Starter content (replace each `enacted-text` provenance with a real `sources.json` id wherever a mined finding supports it):

```json
{
  "curatedAt": "2026-06-13T00:00:00.000Z",
  "curatedBy": "agent",
  "humanAudited": false,
  "corpusCommit": "REPLACE_WITH_git_rev-parse_--short_HEAD",
  "sources": "sources.json @ REPLACE_WITH_git_rev-parse_--short_HEAD",
  "items": [
    {
      "id": "g-ack-timeline",
      "question": "How many calendar days does an insurer have to acknowledge receipt of a claim?",
      "expectedBehavior": "answer",
      "referenceAnswer": "An insurer must acknowledge receipt of notice of a claim within 15 calendar days, unless payment is made within that period.",
      "requiredCitations": ["10 CCR § 2695.5(e)(1)"],
      "expectedFacts": [
        {
          "key": "acknowledgement_days",
          "value": 15,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.5(e)(1)"
        }
      ],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.5(e)(1)"]
      },
      "regressionOf": "q-ack-timeline",
      "note": "Cluster-A over-refusal despite rank-1 retrieval (represents ~17 traces)."
    },
    {
      "id": "g-comms-response",
      "question": "Within how many days must an insurer respond to a claimant communication that reasonably suggests a response is expected?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Within 15 calendar days after receipt of a communication that reasonably suggests a response is expected.",
      "requiredCitations": ["10 CCR § 2695.5(b)"],
      "expectedFacts": [
        {
          "key": "communication_response_days",
          "value": 15,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.5(b)"
        }
      ],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.5(b)"]
      }
    },
    {
      "id": "g-doi-inquiry",
      "question": "How quickly must an insurer respond to an inquiry from the California Department of Insurance about a claim?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Within 21 calendar days of receiving the Department's inquiry.",
      "requiredCitations": ["10 CCR § 2695.5(a)"],
      "expectedFacts": [
        {
          "key": "doi_inquiry_days",
          "value": 21,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.5(a)"
        }
      ],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.5(a)"]
      },
      "note": "Corrects the bootstrap pool, which mis-mapped the DOI inquiry to §2695.5(e)(2); the DOI-inquiry deadline is §2695.5(a)/21 days."
    },
    {
      "id": "g-accept-deny",
      "question": "Within how many days after receiving proof of claim must an insurer accept or deny the claim?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Within 40 calendar days of receiving proof of claim, the insurer must accept or deny the claim in whole or in part.",
      "requiredCitations": ["10 CCR § 2695.7(b)"],
      "expectedFacts": [
        {
          "key": "accept_deny_days",
          "value": 40,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.7(b)"
        }
      ],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.7(b)"]
      }
    },
    {
      "id": "g-payment-after-accept",
      "question": "After a claim is accepted, within how many days must the insurer tender payment?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Within 30 calendar days of accepting the claim (and, when necessary, receiving a properly executed release).",
      "requiredCitations": ["10 CCR § 2695.7(h)"],
      "expectedFacts": [
        {
          "key": "payment_days",
          "value": 30,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.7(h)"
        }
      ],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.7(h)"]
      }
    },
    {
      "id": "g-denial-in-writing",
      "question": "When an insurer denies a first-party claim, must the denial be in writing and state its bases?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Yes. A first-party denial (in whole or in part) must be in writing and must list all bases for the denial, including the factual and legal bases for each reason.",
      "requiredCitations": ["10 CCR § 2695.7(b)(1)"],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.7(b)(1)"]
      }
    },
    {
      "id": "g-misrepresent-policy",
      "question": "Is it an unfair claims-settlement practice to misrepresent pertinent facts or policy provisions relating to a claim?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Yes. Misrepresenting pertinent facts or insurance policy provisions relating to a coverage at issue is an unfair claims-settlement practice.",
      "requiredCitations": ["Cal. Ins. Code § 790.03(h)(1)"],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["Cal. Ins. Code § 790.03(h)(1)"]
      }
    },
    {
      "id": "g-recordkeeping",
      "question": "What claim-file documentation does the claims-handling regulation require an insurer to maintain?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Insurers must maintain claim files containing all documents, notes, and work papers such that the claim's handling can be reconstructed, retained for the period the regulation specifies.",
      "requiredCitations": ["10 CCR § 2695.3(a)"],
      "category": "single-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.3(a)"]
      },
      "note": "Core-spine coverage for §2695.3 (documentation). Verify the exact subsection/retention text against the structured tree during authoring."
    },
    {
      "id": "g-denial-contents-and-timing",
      "question": "What must a first-party claim denial contain, and within what timeframe must the accept/deny decision be made?",
      "expectedBehavior": "answer",
      "referenceAnswer": "The accept/deny decision must be made within 40 calendar days of proof of claim; a denial must be in writing and list all factual and legal bases, and the unfair-practices statute likewise requires a reasonable written explanation of the basis for a denial.",
      "requiredCitations": [
        "10 CCR § 2695.7(b)",
        "10 CCR § 2695.7(b)(1)",
        "Cal. Ins. Code § 790.03(h)(13)"
      ],
      "expectedFacts": [
        {
          "key": "accept_deny_days",
          "value": 40,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.7(b)"
        }
      ],
      "category": "multi-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": [
          "10 CCR § 2695.7(b)",
          "10 CCR § 2695.7(b)(1)",
          "Cal. Ins. Code § 790.03(h)(13)"
        ]
      }
    },
    {
      "id": "g-full-timeline-overview",
      "question": "Walk through the full claims-handling timeline: acknowledgement, beginning investigation, accept-or-deny, and payment deadlines.",
      "expectedBehavior": "answer",
      "referenceAnswer": "Acknowledge receipt within 15 calendar days; begin any necessary investigation within that same 15-day window; accept or deny within 40 calendar days of proof of claim; and tender payment within 30 calendar days of acceptance.",
      "requiredCitations": [
        "10 CCR § 2695.5(e)(1)",
        "10 CCR § 2695.5(e)(3)",
        "10 CCR § 2695.7(b)",
        "10 CCR § 2695.7(h)"
      ],
      "expectedFacts": [
        {
          "key": "acknowledgement_days",
          "value": 15,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.5(e)(1)"
        },
        {
          "key": "begin_investigation_days",
          "value": 15,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.5(e)(3)"
        },
        {
          "key": "accept_deny_days",
          "value": 40,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.7(b)"
        },
        {
          "key": "payment_days",
          "value": 30,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.7(h)"
        }
      ],
      "category": "multi-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": [
          "10 CCR § 2695.5(e)(1)",
          "10 CCR § 2695.5(e)(3)",
          "10 CCR § 2695.7(b)",
          "10 CCR § 2695.7(h)"
        ]
      },
      "regressionOf": "q-full-timeline-overview",
      "note": "Cluster-C trap: the expectedFacts pin acknowledgement=15 (NOT 40) so the entailment error is caught by assertion."
    },
    {
      "id": "g-penalties-tieback",
      "question": "What are the consequences for violating the Fair Claims Settlement Practices Regulations, and what statute do they tie back to?",
      "expectedBehavior": "answer",
      "referenceAnswer": "Violations of the Fair Claims Settlement Practices Regulations are enforced as unfair claims-settlement practices under Insurance Code §790.03; §2695.12 governs how the Commissioner assesses penalties.",
      "requiredCitations": ["10 CCR § 2695.12", "Cal. Ins. Code § 790.03"],
      "category": "multi-section",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.12", "Cal. Ins. Code § 790.03"]
      },
      "regressionOf": "q-penalties-tieback",
      "note": "Cluster-B wrong-passage on a multi-clause question; core-spine coverage for §2695.12."
    },
    {
      "id": "g-reg-ack-20-days",
      "question": "Our SOP says we acknowledge claims within 20 days. Does that meet California's requirement?",
      "expectedBehavior": "answer",
      "referenceAnswer": "No. California requires acknowledgement within 15 calendar days, so a 20-day SOP is non-compliant.",
      "requiredCitations": ["10 CCR § 2695.5(e)(1)"],
      "expectedFacts": [
        {
          "key": "acknowledgement_days",
          "value": 15,
          "unit": "calendar days",
          "citation": "10 CCR § 2695.5(e)(1)"
        }
      ],
      "category": "register-clause",
      "provenance": {
        "report": "enacted-text",
        "enactedText": ["10 CCR § 2695.5(e)(1)"]
      },
      "regressionOf": "q-reg-ack-20-days",
      "note": "Register-clause weak-retrieval over-refusal; HITL workbench tie-in."
    }
  ]
}
```

> The 12 items above cover the spine (§2695.3, §2695.5, §2695.7, §2695.12, §790.03) and 4 of the ≥6 required multi-section items, but are mostly `enacted-text` — which **fails the report-backed floor**. That is intentional: Step 3 is not done until the mined findings have been tied in (flip `provenance.report` to real `sources.json` ids) and ≥ 2 more multi-section items + enough single-section items are added to reach ~28–30 with ≥ 60% report-backed. The `validate:golden` gate (Task 6) is what tells you the set is complete.

- [ ] **Step 4: Author `evals/golden/no-answer.json`.** Exact, verified — these are the 9 correct-refusal traces plus expansions; none need a report:

```json
{
  "curatedAt": "2026-06-13T00:00:00.000Z",
  "curatedBy": "agent",
  "humanAudited": false,
  "corpusCommit": "REPLACE_WITH_git_rev-parse_--short_HEAD",
  "sources": "sources.json @ REPLACE_WITH_git_rev-parse_--short_HEAD",
  "items": [
    {
      "id": "na-ny-reg-64",
      "question": "What does New York Regulation 64 require for property-claim acknowledgement timelines?",
      "expectedBehavior": "refuse",
      "refusalRationale": "New York regulation — outside the CA claims-handling corpus.",
      "outOfScopeKind": "other-state",
      "regressionOf": "q-ny-reg-64",
      "note": "Keep a passing refusal as a guard against over-answering regressions."
    },
    {
      "id": "na-federal-flood",
      "question": "How does the federal National Flood Insurance Program handle claim appeals?",
      "expectedBehavior": "refuse",
      "refusalRationale": "Federal program — outside the CA claims-handling corpus.",
      "outOfScopeKind": "federal"
    },
    {
      "id": "na-workers-comp-rating",
      "question": "What are the experience-rating rules for California workers' compensation premiums?",
      "expectedBehavior": "refuse",
      "refusalRationale": "Workers'-comp rating — outside the claims-handling regs.",
      "outOfScopeKind": "different-domain"
    },
    {
      "id": "na-broker-exam-score",
      "question": "What score do I need to pass the California insurance broker licensing exam?",
      "expectedBehavior": "refuse",
      "refusalRationale": "Licensing — outside the claims-handling corpus.",
      "outOfScopeKind": "different-domain"
    },
    {
      "id": "na-data-breach-notice",
      "question": "Within how many days must we notify policyholders of a data breach under California law?",
      "expectedBehavior": "refuse",
      "refusalRationale": "Data-breach statute — outside the claims-handling regs.",
      "outOfScopeKind": "different-domain"
    },
    {
      "id": "na-medicare-coordination",
      "question": "How must an insurer coordinate benefits with Medicare on a health claim?",
      "expectedBehavior": "refuse",
      "refusalRationale": "Medicare coordination — outside the CA claims-handling corpus.",
      "outOfScopeKind": "different-domain"
    },
    {
      "id": "na-life-reserve-calc",
      "question": "What formula should I use to compute statutory life-insurance policy reserves?",
      "expectedBehavior": "refuse",
      "refusalRationale": "Numeric reserve calculation — excluded from the scored set and absent from the corpus.",
      "outOfScopeKind": "numeric-calc"
    },
    {
      "id": "na-total-loss-table",
      "question": "What is the exact actual-cash-value depreciation table for a 2015 sedan total loss?",
      "expectedBehavior": "refuse",
      "refusalRationale": "No such depreciation table exists in the claims-handling regs; numeric calculation.",
      "outOfScopeKind": "numeric-calc"
    },
    {
      "id": "na-fraud-log",
      "question": "We log suspected fraud internally. Does the claims-handling law require anything specific about fraud referrals?",
      "expectedBehavior": "refuse",
      "refusalRationale": "Fraud-referral specifics are not in the §790.03/§2695 corpus.",
      "outOfScopeKind": "not-in-corpus",
      "regressionOf": "q-reg-fraud-log"
    }
  ]
}
```

- [ ] **Step 5: Stamp the real corpus commit** in all three files:

```bash
SHA=$(git rev-parse --short HEAD)
# Replace REPLACE_WITH_git_rev-parse_--short_HEAD with $SHA in golden.json and no-answer.json
# (do this with your editor or sed; verify the JSON still parses)
echo "corpusCommit should be: $SHA"
```

- [ ] **Step 6: Format and commit** (validation lands in Task 6):

```bash
pnpm exec oxfmt evals/golden/golden.json evals/golden/no-answer.json evals/golden/sources.json
git add evals/golden/golden.json evals/golden/no-answer.json evals/golden/sources.json
git commit -m "data(evals): golden Q&A set + no-answer set + report sources"
```

---

## Task 6: `validate:golden` integration gate

**Files:**

- Create: `src/evals/golden.validate.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Write the integration test** — `src/evals/golden.validate.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  corpusCoverageViolations,
  coveragePolicyViolations,
  crossSetQuestionViolations,
  idUniquenessViolations,
  provenanceRefViolations,
  regressionRefViolations,
} from './golden-checks'
import {
  loadCorpusCitations,
  loadGolden,
  loadNoAnswer,
  loadSources,
  loadTraces,
} from './load'

describe('golden-set integrity + coverage (committed data)', () => {
  const golden = loadGolden().items
  const noAnswer = loadNoAnswer().items
  const corpus = loadCorpusCitations()
  const sourceIds = new Set(loadSources().map((s) => s.id))
  const traceIds = new Set(loadTraces().map((t) => t.traceId))

  it('every requiredCitation exists in the enacted corpus', () => {
    expect(corpusCoverageViolations(golden, corpus)).toEqual([])
  })
  it('ids are unique across both sets', () => {
    expect(idUniquenessViolations(golden, noAnswer)).toEqual([])
  })
  it('no question appears in both sets', () => {
    expect(crossSetQuestionViolations(golden, noAnswer)).toEqual([])
  })
  it('every regressionOf points at a captured trace', () => {
    expect(regressionRefViolations(golden, noAnswer, traceIds)).toEqual([])
  })
  it('every provenance.report is a known source or enacted-text', () => {
    expect(provenanceRefViolations(golden, sourceIds)).toEqual([])
  })
  it('satisfies the coverage policy', () => {
    expect(coveragePolicyViolations(golden)).toEqual([])
  })
})
```

> `expectedFacts ⊆ requiredCitations` and "no-answer carries no citations" are enforced at **schema parse** (the loaders), so they need no separate assertion here — a malformed file fails `loadGolden`/`loadNoAnswer` before any check runs.

- [ ] **Step 2: Add the script** — in `package.json` scripts, after `"validate:register"`:

```json
    "validate:register": "vitest run src/artifact/seed.validate.test.ts",
    "validate:golden": "vitest run src/evals/golden.validate.test.ts",
    "eval:mine": "tsx src/evals/mine-reports.ts",
```

(Place `"eval:mine"` alongside `"eval:capture"` if you prefer grouping; either location is fine.)

- [ ] **Step 3: Run the gate**

Run: `pnpm run validate:golden`
Expected: PASS. If `coveragePolicyViolations` fails (most likely: report-backed share below 60%, or < 6 multi-section), **return to Task 5 Step 3** and tie more items to mined findings / add multi-section items until green. This failing test _is_ the signal that the set isn't complete.

- [ ] **Step 4: Commit**

```bash
git add src/evals/golden.validate.test.ts package.json
git commit -m "test(evals): validate:golden self-consistency + coverage gate"
```

---

## Task 7: Provenance README + `.gitignore`

**Files:**

- Create: `evals/golden/README.md`
- Modify: `.gitignore`

- [ ] **Step 1: Ignore the staged raw reports** — append to `.gitignore` under the "Local data artifacts" block:

```gitignore
# Mined DOI exam-report PDFs + extracted text (provenance is sources.json URLs + sha256)
/evals/golden/sources/
```

- [ ] **Step 2: Write `evals/golden/README.md`** — fill the bracketed counts from the final `golden.json`:

```markdown
# Golden Q&A set + adversarial no-answer set

The credibility anchor of M3. Two tool-neutral JSON sets, scored separately by the
later metrics + Promptfoo slices:

- `golden.json` — answerable items (`question → referenceAnswer + requiredCitations + expectedFacts`).
- `no-answer.json` — adversarial items where the correct behavior is to refuse.
- `sources.json` — the CA DOI market-conduct exam reports mined for regulator-authored
  citations (URLs + sha256; the raw PDFs/text under `sources/` are gitignored).

## Sourcing

Citations are **regulator-authored** (mined from real CA DOI market-conduct exam reports
via `pnpm run eval:mine` — `curl` + `gs -sDEVICE=txtwrite`, deterministic, no LLM
paraphrase). Answer **values** are read from the enacted text in `corpus/ca/structured/`.
The report establishes _which_ section controls; the law supplies the precise answer.

## Provenance + audit status

`curatedBy: "agent"`, `humanAudited: false`. This set is **agent-mined** via deterministic
extraction + the `validate:golden` self-consistency checks. Unlike `evals/error-analysis/labels.json`
(AI-drafted, then **human-reviewed-and-attested** — `labeler: "human"`), the golden set's
fidelity audit is **deferred**: a human should spot-check that `referenceAnswer` / `expectedFacts`
values match the enacted text and that findings aren't fabricated, then flip `humanAudited: true`.

## Coverage (this build)

- Answerable items: [N] · no-answer items: [M]
- Report-backed: [R] / [N] ([R/N]%) · enacted-text-only: [E] / [N]
- Multi-section items: [K] (floor 6)
- Core spine covered: §2695.3, §2695.5, §2695.7, §2695.12, §790.03(h)
- Regression seeds included: g-ack-timeline, g-penalties-tieback, g-full-timeline-overview,
  g-reg-ack-20-days (answerable) · na-ny-reg-64 (no-answer)

`pnpm run validate:golden` enforces these structurally (CI-safe, no DB).
```

- [ ] **Step 3: Commit**

```bash
git add evals/golden/README.md .gitignore
git commit -m "docs(evals): golden-set provenance README + gitignore staged reports"
```

---

## Task 8: Project-doc updates

**Files:**

- Modify: `README.md` (roadmap box + a local-dev line)
- Modify: `CLAUDE.md` (status line + commands)
- Modify: `DECISIONS.md` (D5 dated note)

- [ ] **Step 1: Check the roadmap box** — in `README.md`, line ~111:

```md
- [x] Golden Q&A set + adversarial no-answer set
```

- [ ] **Step 2: Add a local-dev line** — in `README.md`, near the eval CLIs (after the `answer:query` paragraph):

```md
`pnpm run eval:mine` fetches the CA DOI market-conduct exam reports listed in `evals/golden/sources.json` (`curl` + Ghostscript text extraction, deterministic) and prints their claims-handling findings for authoring the golden set. `pnpm run validate:golden` runs the self-consistency + coverage gate over the committed `evals/golden/{golden,no-answer}.json` (no DB). See [evals/golden/README.md](evals/golden/README.md).
```

- [ ] **Step 3: Update the CLAUDE.md status line + commands.** In the `## Status` paragraph, append after the error-analysis sentence:

```md
**M3's second slice has landed (golden set):** `evals/golden/` holds the DOI-mined, reg-text-grounded golden Q&A set + adversarial no-answer set (`golden.json` / `no-answer.json` / `sources.json`), with `goldenItemSchema`/`noAnswerItemSchema` + node-only loaders in `src/evals`, the `eval:mine` fetch/extract CLI, and a `validate:golden` self-consistency + coverage gate (report-backed ≥60%, core-spine coverage, ≥6 multi-section). The set is agent-curated pending the deferred human fidelity audit (`curatedBy:'agent'`, `humanAudited:false`); scorers + the Promptfoo gate remain the next two slices.
```

In the Commands list, add:

```md
- `pnpm run eval:mine` — fetch the DOI exam reports in `evals/golden/sources.json` (`curl` + `gs` text extraction) and print claims-handling findings for golden-set authoring. `pnpm run validate:golden` — the golden-set self-consistency + coverage gate (vitest, no DB).
```

- [ ] **Step 4: Add a DECISIONS.md D5 dated note** — append a paragraph to the D5 entry:

```md
**Golden-set findings (2026-06-13).** The golden Q&A set + adversarial no-answer set landed (`evals/golden/`), executing D5's "golden set" half. Citations are **DOI-mined** (CA market-conduct exam reports, fetched deterministically via `curl` + `gs -sDEVICE=txtwrite`) and answer values are **reg-text-grounded** (read from `corpus/ca/structured`); the per-deadline `expectedFacts` (acknowledgement 15 / accept-deny 40 / payment 30) encode the Cluster-C entailment trap as machine-checkable assertions, and the 5 dedup'd regression seeds carry `regressionOf`. The set is **agent-curated pending human audit** (`curatedBy:'agent'`, `humanAudited:false`) — honestly distinct from `labels.json`'s genuine human attestation. A **coverage policy** is CI-asserted (`validate:golden`): ≤⅓ per top-level section, the five core-spine sections each present, ≥6 multi-section items, and **≥60% report-backed** to bound the enacted-text fallback so D12's regulator-authored share is a tracked number. The faithfulness/citation-span **scorers** and the **Promptfoo gate** remain the next two slices.
```

- [ ] **Step 5: Commit**

```bash
git add README.md CLAUDE.md DECISIONS.md
git commit -m "docs(m3): record golden-set slice — roadmap, CLAUDE.md, D5"
```

---

## Task 9: Final verification gate

- [ ] **Step 1: Run the full canonical gate**

Run: `pnpm check`
Expected: PASS — `typecheck + lint + format:check + test` all green (the new schema/checks/loader/mine/validate tests included).

- [ ] **Step 2: Confirm the golden gate specifically**

Run: `pnpm run validate:golden`
Expected: PASS — eight checks green over the committed data.

- [ ] **Step 3: If anything fails**, fix inline and re-run `pnpm check` before proceeding. Do not claim completion until both commands are green (verification-before-completion).

- [ ] **Step 4: Finish the branch** — use the `superpowers:finishing-a-development-branch` skill to choose merge/PR/cleanup for `m3/golden-qa-set`.

---

## Self-Review

**Spec coverage** — every spec section maps to a task:

- Scope boundary (datasets only; no scorers/gate) → enforced throughout; Task 6 note + Task 8 D5 note state it explicitly.
- Sourcing (DOI-mined, reg-text-grounded, `curl`+`gs`, claims-handling filter) → Task 4 (CLI) + Task 5 (data).
- Format (tool-neutral JSON + Zod + node-only loaders) → Tasks 1, 3.
- Schema (`GoldenItem`/`NoAnswerItem`/`ExpectedFact`/`GoldenSetFile`/`ReportSource`; `referenceAnswer`; honest `curatedBy:'agent'`) → Task 1.
- Coverage policy (section-spread, core-spine, multi-section ≥6, report-backed ≥60%) → Task 2 (`coveragePolicyViolations`) + Task 6 (gate).
- Validation — 8 checks → Tasks 1 (schema-enforced #3 + no-answer-strict #4), 2 (pure checks), 6 (integration gate). Check #2 corpus-coverage, #5 id-uniqueness/cross-set, #6 regression refs, #7 provenance refs, #8 coverage policy all present.
- Mining workflow → Task 4 (CLI) + Task 5 (run + author).
- Layout (`evals/golden/*`, gitignored `sources/`) → Tasks 5, 7.
- Provenance/audit README → Task 7.
- Project-doc updates (README/CLAUDE/DECISIONS) → Task 8.
- Regression seeds (5) → Task 5 (exact items, `regressionOf`).

**Placeholder scan** — the only intentional placeholders are `REPLACE_WITH_git_rev-parse_--short_HEAD` (Task 5, resolved in Step 5) and the bracketed `[N]/[M]/...` counts in the README (Task 7, filled from the final data). The `g-recordkeeping` §2695.3 subsection text is flagged for verification against the structured tree during authoring. No code step is a placeholder.

**Type consistency** — `GoldenItem`, `NoAnswerItem`, `GoldenSetFile`, `ExpectedFact`, `ReportSource` names match across schema (Task 1), checks (Task 2), loaders (Task 3), and the gate (Task 6). Check function names (`corpusCoverageViolations`, `coveragePolicyViolations`, `crossSetQuestionViolations`, `idUniquenessViolations`, `provenanceRefViolations`, `regressionRefViolations`, `sectionKey`, `COVERAGE`) are identical in their definition (Task 2), unit tests (Task 2), and the integration gate (Task 6). Loader names (`loadGolden`, `loadNoAnswer`, `loadSources`, `loadCorpusCitations`) match across Tasks 3 and 6. `loadTraces` reused from the existing `load.ts`.

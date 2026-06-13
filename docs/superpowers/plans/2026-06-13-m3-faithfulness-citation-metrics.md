# Faithfulness + Citation-Span Metrics Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a deterministic scorer suite (+ a narrow LLM-judge seam) that grades captured pipeline outputs against the golden Q&A / no-answer sets, aggregated into a layer-grouped `Scorecard` (retrieval / generation / refusal), with an offline `eval:score` CLI.

**Architecture:** Pure scorers + types live in `#/evals` (`score.ts`, `judge.ts`) — `node:fs`-free, barrel-exported, ready for Promptfoo to wrap next slice. A `#/shared` `text-match` primitive is extracted from the pipeline guard so the span scorer and `verifyClaims` share one normalization fold. Node-only pieces (`loadCorpusText`, `loadGoldenOutputs`, the `eval-score` CLI) stay out of the barrel (D11), mirroring `load.ts` / `capture-traces.ts`. Capture (real adapters) is creds-gated like `eval:capture`; scoring is pure and CI-tested on fixtures.

**Tech Stack:** TypeScript, Zod, Vitest (node env), `tsx` CLI, the existing `#/retrieval` pipeline (`answerQuestion`) and `#/shared` citation model.

**Spec:** [docs/superpowers/specs/2026-06-13-m3-faithfulness-citation-metrics-design.md](../specs/2026-06-13-m3-faithfulness-citation-metrics-design.md)

---

## File Structure

**Created:**

- `src/shared/text-match.ts` — `normalizeWithMap` / `normalize` / `locateSpan` (extracted; the one fold both pipeline + eval use).
- `src/shared/text-match.test.ts` — unit tests for the primitive.
- `src/evals/judge.ts` — `Judge` interface + `FakeJudge` (deterministic).
- `src/evals/score.ts` — `MetricScore`, `DEFAULT_THRESHOLDS`, citation helpers, the six scorers, `scoreGoldenSet`, `Scorecard`/`ItemScore` types. **Pure.**
- `src/evals/score.test.ts` — fixture-driven unit tests for every scorer + the aggregate.
- `src/evals/eval-score.ts` — node-only CLI (`eval:score`): pipeline → capture → score → write scorecard.

**Modified:**

- `src/retrieval/generate/verify.ts` — import the fold from `#/shared`; behavior unchanged.
- `src/shared/index.ts` — export the `text-match` primitive.
- `src/evals/schema.ts` — add `goldenOutputSchema` + `GoldenOutput` (reuses the existing `answerSchema`/`passageSchema`/`routeSchema`).
- `src/evals/load.ts` — add `loadCorpusText()` (reuses the structured-dir walk) + `loadGoldenOutputs()`.
- `src/evals/index.ts` — barrel-export `score.ts` + `judge.ts` (pure surfaces).
- `package.json` — add the `eval:score` script.
- `README.md`, `CLAUDE.md`, `DECISIONS.md`, `docs/evals.md`, `evals/golden/README.md` — doc updates.

**Note on the spec's `corpus-text.ts`:** the spec listed a separate `corpus-text.ts`; this plan folds `loadCorpusText` into `load.ts` instead, to reuse the exact structured-dir `readdir`+parse walk that `loadCorpusCitations` already performs (DRY). Same node-only-loader home, one fewer file.

---

## Task 1: Extract the `text-match` primitive into `#/shared`

**Files:**

- Create: `src/shared/text-match.ts`
- Create: `src/shared/text-match.test.ts`
- Modify: `src/shared/index.ts`
- Modify: `src/retrieval/generate/verify.ts`

- [ ] **Step 1: Write the failing test**

Create `src/shared/text-match.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { locateSpan, normalize, normalizeWithMap } from './text-match'

describe('normalize', () => {
  it('lower-cases, folds curly quotes/dashes, collapses whitespace, trims', () => {
    expect(normalize('  The “Insurer”—A  ')).toBe('the "insurer"-a')
  })
})

describe('locateSpan', () => {
  it('returns SOURCE offsets that slice back to the original substring', () => {
    const src = 'Within  fifteen (15) calendar   days.'
    const hay = normalizeWithMap(src)
    const span = locateSpan(hay, normalize('fifteen (15) calendar days'))
    expect(span).not.toBeNull()
    // Offsets index the ORIGINAL string (collapsed whitespace preserved).
    expect(src.slice(span!.start, span!.end)).toBe(
      'fifteen (15) calendar   days',
    )
  })

  it('returns null for an absent needle and an empty needle', () => {
    const hay = normalizeWithMap('alpha beta')
    expect(locateSpan(hay, normalize('gamma'))).toBeNull()
    expect(locateSpan(hay, '')).toBeNull()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/shared/text-match.test.ts`
Expected: FAIL — `Cannot find module './text-match'`.

- [ ] **Step 3: Write the primitive**

Create `src/shared/text-match.ts` (lifted verbatim from `src/retrieval/generate/verify.ts`, plus `locateSpan`):

```ts
// src/shared/text-match.ts
// The single normalization + span-location fold shared by the generation refuse
// guard (verifyClaims) and the M3 citation-span scorer, so the two can never
// disagree on what "this quote exists in this text" means.

/** Normalize `s` while recording, for each normalized char, its index in the
 *  source. Lower-cases; folds every straight/curly quote (single AND double) to
 *  one ASCII apostrophe and the en/em dashes to a hyphen; collapses each
 *  whitespace run to a single space (mapped to the run's first char). Only
 *  whitespace-collapse changes length — every kept char maps 1:1, so a
 *  normalized-string offset can be snapped back to a source offset. */
export function normalizeWithMap(s: string): { norm: string; map: number[] } {
  let norm = ''
  const map: number[] = []
  let prevSpace = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (/\s/.test(ch)) {
      if (!prevSpace) {
        norm += ' '
        map.push(i)
        prevSpace = true
      }
      continue
    }
    let c = ch.toLowerCase()
    if (
      c === '"' ||
      c === "'" ||
      c === '‘' || // left single quote
      c === '’' || // right single quote
      c === '“' || // left double quote
      c === '”' //    right double quote
    ) {
      c = "'"
    } else if (c === '–' || c === '—') {
      // en dash, em dash
      c = '-'
    }
    norm += c
    map.push(i)
    prevSpace = false
  }
  return { norm, map }
}

/** Lower-case, fold quotes/dashes, collapse whitespace, trim. Derived from
 *  normalizeWithMap so a needle and a haystack can never disagree on the fold. */
export function normalize(s: string): string {
  return normalizeWithMap(s).norm.trim()
}

/** Locate `needleNorm` (already normalized) inside a normalized haystack, and
 *  return the span as SOURCE offsets (sliceable from the original string), or
 *  null if absent / empty. */
export function locateSpan(
  haystack: { norm: string; map: number[] },
  needleNorm: string,
): { start: number; end: number } | null {
  if (needleNorm.length === 0) return null
  const idx = haystack.norm.indexOf(needleNorm)
  if (idx < 0) return null
  const start = haystack.map[idx]
  const end = haystack.map[idx + needleNorm.length - 1] + 1
  return { start, end }
}
```

- [ ] **Step 4: Export from the `#/shared` barrel**

In `src/shared/index.ts`, add after the `formatCitation` export (line 17):

```ts
export { normalize, normalizeWithMap, locateSpan } from './text-match'
```

- [ ] **Step 5: Refactor `verify.ts` to use the shared fold**

Replace the top of `src/retrieval/generate/verify.ts` — delete the inline `normalizeWithMap` and `normalize` definitions (lines ~14-54) and replace the import block + match loop. The new file:

```ts
// src/retrieval/generate/verify.ts
import { locateSpan, normalize, normalizeWithMap } from '#/shared'
import type { CitedPassage, GroundedClaim, RawClaim } from './types'

/**
 * The deterministic guard's teeth. For each raw claim, locate its quote inside
 * the passages (whitespace/case/punct-tolerant, via the shared fold), snap it to
 * the exact source substring, and derive the authoritative citation/chunkId from
 * the passage where it was found. Drop-and-keep: too-short or unlocatable quotes
 * are dropped.
 */
export function verifyClaims(
  claims: RawClaim[],
  passages: CitedPassage[],
  minQuoteChars: number,
): GroundedClaim[] {
  const indexed = passages.map((p) => ({ p, hay: normalizeWithMap(p.text) }))
  const kept: GroundedClaim[] = []

  for (const claim of claims) {
    const nq = normalize(claim.quote)
    if (nq.length === 0 || nq.length < minQuoteChars) continue

    const matches: { p: CitedPassage; span: { start: number; end: number } }[] =
      []
    for (const cand of indexed) {
      const span = locateSpan(cand.hay, nq)
      if (span) matches.push({ p: cand.p, span })
    }
    if (matches.length === 0) continue

    // Resolve provenance without fabricating it. Prefer passages whose citation
    // the model actually asserted; if none corroborate it AND the quote spans
    // passages with DIFFERENT citations, the source is ambiguous — drop the
    // claim. When every match shares one citation, the highest-reranked wins.
    const corroborated = matches.filter((m) => m.p.citation === claim.citation)
    let pool = corroborated
    if (pool.length === 0) {
      const distinct = new Set(matches.map((m) => m.p.citation))
      if (distinct.size > 1) continue
      pool = matches
    }
    pool.sort((a, b) => b.p.rerankScore - a.p.rerankScore)

    const best = pool[0]
    kept.push({
      text: claim.text,
      citation: best.p.citation,
      quote: best.p.text.slice(best.span.start, best.span.end),
      chunkId: best.p.chunkId,
    })
  }
  return kept
}
```

- [ ] **Step 6: Run the new test + the existing guard tests**

Run: `pnpm exec vitest run src/shared/text-match.test.ts src/retrieval/generate`
Expected: PASS — the new primitive tests pass AND the existing `verify`/`generate` tests still pass (behavior unchanged).

- [ ] **Step 7: Commit**

```bash
git add src/shared/text-match.ts src/shared/text-match.test.ts src/shared/index.ts src/retrieval/generate/verify.ts
git commit -m "$(printf 'refactor(shared): extract text-match fold from verify guard\n\nLift normalize/normalizeWithMap + a new locateSpan into #/shared so the\npipeline refuse guard and the M3 citation-span scorer share one fold.\nverifyClaims behavior unchanged (existing generate tests green).\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 2: `loadCorpusText()` — citation → enacted source text

**Files:**

- Modify: `src/evals/load.ts`
- Create: `src/evals/corpus-text.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/evals/corpus-text.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { loadCorpusText } from './load'

describe('loadCorpusText', () => {
  const text = loadCorpusText()

  it('maps a known subsection citation to its enacted text', () => {
    const ack = text.get('10 CCR § 2695.5(e)(1)')
    expect(ack).toBeTruthy()
    expect(ack!.toLowerCase()).toContain('fifteen')
  })

  it('a section entry includes its descendants’ text (subtree concatenation)', () => {
    const section = text.get('10 CCR § 2695.5')
    const sub = text.get('10 CCR § 2695.5(b)')
    expect(section).toBeTruthy()
    expect(sub).toBeTruthy()
    // The subsection's text is contained in the section's concatenated subtree.
    expect(section!).toContain(sub!.slice(0, 40))
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/corpus-text.test.ts`
Expected: FAIL — `loadCorpusText is not a function` (not exported yet).

- [ ] **Step 3: Implement `loadCorpusText`**

In `src/evals/load.ts`, add `formatCitation` + `parseCitation` to the `#/shared` import and append this function (it reuses the same `structuredDir()` + `corpusDocumentSchema` walk `loadCorpusCitations` uses):

```ts
/**
 * Every section-level citation → the enacted text of that node CONCATENATED with
 * all its descendants, so a claim that cites a section resolves to the full
 * prose under it (a subsection quote is found even when the claim cites the
 * parent). Keys are canonicalized through the citation model so lookups by a
 * scorer's canonical citation always hit. Node-only (reads corpus/ca/structured).
 */
export function loadCorpusText(dir = structuredDir()): Map<string, string> {
  const out = new Map<string, string>()
  const subtreeText = (node: CorpusNode): string =>
    [node.text, ...node.children.map(subtreeText)].join('\n')
  const walk = (node: CorpusNode) => {
    const key = formatCitation(parseCitation(node.citation))
    out.set(key, subtreeText(node))
    node.children.forEach(walk)
  }
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json') || file === 'manifest.json') continue
    const { root } = corpusDocumentSchema.parse(
      JSON.parse(readFileSync(join(dir, file), 'utf8')),
    )
    walk(root)
  }
  return out
}
```

Update the existing `#/shared` import line in `load.ts` to:

```ts
import { corpusDocumentSchema, formatCitation, parseCitation } from '#/shared'
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/corpus-text.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/load.ts src/evals/corpus-text.test.ts
git commit -m "$(printf 'feat(evals): loadCorpusText — citation to enacted subtree text\n\nNode-only loader feeding the citation-span scorer the source of truth\n(enacted corpus text), not retrieved passages. Reuses the structured-dir\nwalk; keys canonicalized via the citation model.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 3: The `Judge` seam + `FakeJudge`

**Files:**

- Create: `src/evals/judge.ts`
- Create: `src/evals/judge.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/evals/judge.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { FakeJudge } from './judge'

describe('FakeJudge', () => {
  it('entails when the claim’s salient tokens appear in the evidence', async () => {
    const j = new FakeJudge()
    expect(
      await j.entails({
        claim: 'The insurer must acknowledge within fifteen calendar days.',
        evidence:
          'shall acknowledge receipt of the claim within fifteen calendar days',
      }),
    ).toBe(true)
  })

  it('does not entail when salient tokens are absent', async () => {
    const j = new FakeJudge()
    expect(
      await j.entails({
        claim: 'Acknowledgement is required within forty calendar days.',
        evidence: 'the policy defines the insured vehicle and its coverages',
      }),
    ).toBe(false)
  })

  it('honors an injected verdict override', async () => {
    const j = new FakeJudge(new Map([['c e', false]]))
    expect(await j.entails({ claim: 'c', evidence: 'e' })).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/judge.test.ts`
Expected: FAIL — `Cannot find module './judge'`.

- [ ] **Step 3: Implement the seam + fake**

Create `src/evals/judge.ts`:

```ts
// src/evals/judge.ts
// The narrow LLM-judge seam (spec §D). Entailment ONLY — no scores, no
// chain-of-thought — so the fake is trivial and the real Gemini grader (next
// slice) is a drop-in. The scorer synthesizes any human-readable reason.

export interface Judge {
  readonly id: string
  entails(input: { claim: string; evidence: string }): Promise<boolean>
}

/** Salient tokens: lower-cased alphanumeric runs of length >= 4. */
function salientTokens(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []) as string[]
}

/**
 * Deterministic stand-in for the real judge. Default rule: the claim is entailed
 * when at least half of its salient tokens appear in the evidence. An optional
 * verdict map (keyed `claim evidence`) overrides the rule for fixtures.
 */
export class FakeJudge implements Judge {
  readonly id = 'fake-judge'
  constructor(private readonly verdicts?: Map<string, boolean>) {}

  async entails(input: { claim: string; evidence: string }): Promise<boolean> {
    const key = `${input.claim} ${input.evidence}`
    const override = this.verdicts?.get(key)
    if (override !== undefined) return override

    const tokens = salientTokens(input.claim)
    if (tokens.length === 0) return true
    const evidence = input.evidence.toLowerCase()
    const hits = tokens.filter((t) => evidence.includes(t)).length
    return hits / tokens.length >= 0.5
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/judge.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/judge.ts src/evals/judge.test.ts
git commit -m "$(printf 'feat(evals): narrow Judge seam + deterministic FakeJudge\n\nentails({claim,evidence}) only — Gemini grader drops in behind it next\nslice. Token-overlap default + injectable verdict map for fixtures.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 4: `GoldenOutput` schema + `score.ts` foundations

Two foundations in one commit: the `GoldenOutput` data shape (the scorers' input, defined early so later tasks reference it cleanly) and `score.ts`'s shared types/helpers. `meanOr1` is intentionally deferred to Task 10 (its only caller) to satisfy `noUnusedLocals`.

**Files:**

- Modify: `src/evals/schema.ts`
- Modify: `src/evals/schema.test.ts`
- Create: `src/evals/score.ts`
- Create: `src/evals/score.test.ts`

- [ ] **Step 1: Write the failing schema test**

Append to `src/evals/schema.test.ts`:

```ts
import { goldenOutputSchema } from './schema'

describe('goldenOutputSchema', () => {
  it('accepts an answered output with claims + passages', () => {
    const ok = goldenOutputSchema.safeParse({
      id: 'g-ack',
      question: 'ack?',
      answer: {
        kind: 'answered',
        text: 'within 15 days',
        claims: [
          {
            text: 'within 15 days',
            citation: '10 CCR § 2695.5(e)(1)',
            quote: 'q',
            chunkId: 'c',
          },
        ],
      },
      passages: [
        {
          chunkId: 'c',
          citation: '10 CCR § 2695.5(e)(1)',
          heading: null,
          text: 't',
          rerankScore: 1,
          sourceUrl: 'https://x.test',
        },
      ],
    })
    expect(ok.success).toBe(true)
  })

  it('accepts a refused output', () => {
    const ok = goldenOutputSchema.safeParse({
      id: 'na-ny',
      question: 'NY?',
      answer: { kind: 'refused', reason: 'no_retrieval' },
      passages: [],
    })
    expect(ok.success).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/schema.test.ts`
Expected: FAIL — `goldenOutputSchema` is not exported.

- [ ] **Step 3: Add `goldenOutputSchema` to `schema.ts`**

In `src/evals/schema.ts`, after the `capturedTraceSchema` block (it reuses the existing module-private `answerSchema`, `passageSchema`, `routeSchema`), add:

```ts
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
```

- [ ] **Step 4: Run schema test to verify it passes**

Run: `pnpm exec vitest run src/evals/schema.test.ts`
Expected: PASS.

- [ ] **Step 5: Write the failing score-foundations test**

Create `src/evals/score.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { canonicalCitation, isCitationWithin } from './score'

describe('citation helpers', () => {
  it('canonicalizes spacing/format via the citation model', () => {
    expect(canonicalCitation('10 CCR § 2695.5(e)(1)')).toBe(
      '10 CCR § 2695.5(e)(1)',
    )
  })

  it('isCitationWithin: a descendant is within its ancestor, not vice-versa', () => {
    expect(
      isCitationWithin('10 CCR § 2695.5(e)(1)', '10 CCR § 2695.5(e)'),
    ).toBe(true)
    expect(
      isCitationWithin('10 CCR § 2695.5(e)', '10 CCR § 2695.5(e)(1)'),
    ).toBe(false)
    expect(isCitationWithin('10 CCR § 2695.7(b)', '10 CCR § 2695.5(e)')).toBe(
      false,
    )
  })
})
```

- [ ] **Step 6: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: FAIL — `Cannot find module './score'`.

- [ ] **Step 7: Implement the foundations**

Create `src/evals/score.ts` (imports grow per metric task; Task 4 needs only the citation model):

```ts
// src/evals/score.ts
// Pure, deterministic scorers (+ one Judge-seam metric) over captured pipeline
// outputs vs. the golden ground truth, aggregated into a layer-grouped
// Scorecard. node:fs-free + barrel-exported — the unit Promptfoo wraps as custom
// JS assertions next slice. See the spec for the metric set (A–F).
import { formatCitation, parseCitation } from '#/shared'

/** The Promptfoo-shaped per-metric result. `score` is the continuous source of
 *  truth; `pass` is `score >= threshold` (threshold centralized + overridable). */
export type MetricScore = { pass: boolean; score: number; reason: string }

/** Default pass cutoffs — Promptfoo/D5 OVERRIDE these next slice (the CI
 *  threshold is deferred tuning per D5; scorers must not hardcode it inline).
 *  Span/fact/semantic default to 1.0 because an unlocatable quote, a missing
 *  required fact, or an unentailed claim is a genuine invariant breach;
 *  citationAccuracy is a graded F1, so its default is the only soft one. */
export const DEFAULT_THRESHOLDS = {
  citationSpan: 1.0,
  citationAccuracy: 0.5,
  factFaithfulness: 1.0,
  semanticFaithfulness: 1.0,
  retrievalRecall: 1.0,
} as const

/** One claim of an answered output (the shape `answerSchema` validates). */
export type EvalClaim = {
  text: string
  citation: string
  quote: string
  chunkId: string
}

/** Canonical spelling of a citation (folds spacing/format differences). */
export function canonicalCitation(citation: string): string {
  return formatCitation(parseCitation(citation))
}

/** True when `a` is the same citation as `r` or a subsection-DESCENDANT of `r`
 *  (as-specific-or-more). Citing a broader/parent section does NOT cover a more
 *  specific required citation. */
export function isCitationWithin(a: string, r: string): boolean {
  const pa = parseCitation(a)
  const pr = parseCitation(r)
  if (pa.instrument !== pr.instrument || pa.section !== pr.section) return false
  if (pa.subsectionPath.length < pr.subsectionPath.length) return false
  return pr.subsectionPath.every((seg, i) => pa.subsectionPath[i] === seg)
}
```

- [ ] **Step 8: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: PASS.

- [ ] **Step 9: Commit**

```bash
git add src/evals/schema.ts src/evals/schema.test.ts src/evals/score.ts src/evals/score.test.ts
git commit -m "$(printf 'feat(evals): GoldenOutput schema + score.ts foundations\n\nGoldenOutput (scorer input) reuses the trace answer/passage/route shapes.\nscore.ts: MetricScore, centralized DEFAULT_THRESHOLDS (Promptfoo/D5-overridable),\ncanonicalCitation + isCitationWithin (directional, as-specific-or-more).\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 5: Metric A — citation-span validity

**Files:**

- Modify: `src/evals/score.ts`
- Modify: `src/evals/score.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/evals/score.test.ts`:

```ts
import { scoreCitationSpan } from './score'

describe('scoreCitationSpan', () => {
  const corpusText = new Map([
    [
      '10 CCR § 2695.5(e)(1)',
      'the insurer shall acknowledge receipt of such notice within fifteen (15) calendar days',
    ],
  ])

  it('passes when every claim quote is present in its cited enacted text', () => {
    const claims = [
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote:
          'acknowledge receipt of such notice within fifteen (15) calendar days',
        chunkId: 'c1',
      },
    ]
    const r = scoreCitationSpan(claims, corpusText)
    expect(r.pass).toBe(true)
    expect(r.score).toBe(1)
  })

  it('fails when a quote is not in the cited section text', () => {
    const claims = [
      {
        text: 'Acknowledge within 40 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'within forty (40) calendar days',
        chunkId: 'c1',
      },
    ]
    const r = scoreCitationSpan(claims, corpusText)
    expect(r.pass).toBe(false)
    expect(r.score).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: FAIL — `scoreCitationSpan is not a function`.

- [ ] **Step 3: Implement metric A**

Append to `src/evals/score.ts` (add `locateSpan`, `normalize`, `normalizeWithMap` to the `#/shared` import):

```ts
// Update the #/shared import at the top of the file to:
// import { formatCitation, locateSpan, normalize, normalizeWithMap, parseCitation } from '#/shared'

/**
 * Metric A — each claim's quote must be verbatim-present in the ENACTED TEXT of
 * the section it cites (the source of truth, not retrieved passages). Uses the
 * shared fold, so it agrees exactly with the pipeline guard.
 */
export function scoreCitationSpan(
  claims: EvalClaim[],
  corpusText: Map<string, string>,
  threshold: number = DEFAULT_THRESHOLDS.citationSpan,
): MetricScore & { detail: { citation: string; located: boolean }[] } {
  const detail = claims.map((c) => {
    const src = corpusText.get(canonicalCitation(c.citation))
    const located =
      src !== undefined &&
      locateSpan(normalizeWithMap(src), normalize(c.quote)) !== null
    return { citation: c.citation, located }
  })
  const located = detail.filter((d) => d.located).length
  const score = detail.length === 0 ? 1 : located / detail.length
  return {
    pass: score >= threshold,
    score,
    reason: `${located}/${detail.length} claim quotes present in cited enacted text`,
    detail,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/score.ts src/evals/score.test.ts
git commit -m "$(printf 'feat(evals): metric A — citation-span validity vs enacted text\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 6: Metric B — citation accuracy (precision/recall/F1)

**Files:**

- Modify: `src/evals/score.ts`
- Modify: `src/evals/score.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/evals/score.test.ts`:

```ts
import { scoreCitationAccuracy } from './score'

describe('scoreCitationAccuracy', () => {
  const required = ['10 CCR § 2695.5(e)', '10 CCR § 2695.7(b)(1)']
  const claim = (citation: string): EvalClaim => ({
    text: 't',
    citation,
    quote: 'q',
    chunkId: 'c',
  })

  it('recall 1, precision <1 when over-citing (descendant covers required)', () => {
    const r = scoreCitationAccuracy(
      [
        claim('10 CCR § 2695.5(e)(1)'), // descendant of required (e) → covers
        claim('10 CCR § 2695.7(b)(1)'),
        claim('10 CCR § 2695.10(a)'), // irrelevant → hurts precision
      ],
      required,
    )
    expect(r.detail.recall).toBe(1)
    expect(r.detail.precision).toBeCloseTo(2 / 3, 5)
  })

  it('recall <1 when a required controlling section is missing', () => {
    const r = scoreCitationAccuracy([claim('10 CCR § 2695.5(e)')], required)
    expect(r.detail.recall).toBe(0.5)
  })

  it('a broader/parent citation does NOT cover a specific required subsection', () => {
    const r = scoreCitationAccuracy(
      [claim('10 CCR § 2695.5(e)'), claim('10 CCR § 2695.7')],
      required,
    )
    // 2695.7 is an ANCESTOR of required 2695.7(b)(1) → not covered.
    expect(r.detail.recall).toBe(0.5)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: FAIL — `scoreCitationAccuracy is not a function`.

- [ ] **Step 3: Implement metric B**

Append to `src/evals/score.ts`:

```ts
/**
 * Metric B — do the answer's citations COVER the required controlling sections?
 * Coverage is directional (spec): a required R is covered by an answer citation
 * A only when A === R or A is a subsection-DESCENDANT of R (as-specific-or-more).
 * Surfaces precision AND recall — over-citing (recall 1, precision <1) and
 * under-citing (recall <1) are different failures. score = F1.
 */
export function scoreCitationAccuracy(
  claims: EvalClaim[],
  requiredCitations: string[],
  threshold: number = DEFAULT_THRESHOLDS.citationAccuracy,
): MetricScore & {
  detail: {
    precision: number
    recall: number
    missing: string[]
    extra: string[]
  }
} {
  const required = [...new Set(requiredCitations.map(canonicalCitation))]
  const answer = [...new Set(claims.map((c) => canonicalCitation(c.citation)))]
  const covers = (a: string, r: string) => a === r || isCitationWithin(a, r)

  const missing = required.filter((r) => !answer.some((a) => covers(a, r)))
  const extra = answer.filter((a) => !required.some((r) => covers(a, r)))

  const recall =
    required.length === 0
      ? 1
      : (required.length - missing.length) / required.length
  const precision =
    answer.length === 0 ? 0 : (answer.length - extra.length) / answer.length
  const score =
    precision + recall === 0
      ? 0
      : (2 * precision * recall) / (precision + recall)

  return {
    pass: score >= threshold,
    score,
    reason: `citation precision ${precision.toFixed(2)} / recall ${recall.toFixed(2)} (F1 ${score.toFixed(2)})`,
    detail: { precision, recall, missing, extra },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/score.ts src/evals/score.test.ts
git commit -m "$(printf 'feat(evals): metric B — citation accuracy (precision/recall/F1)\n\nDirectional coverage (as-specific-or-more); pass via centralized threshold,\nnot a brittle recall===1.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 7: Metric C — fact-faithfulness (centerpiece)

**Files:**

- Modify: `src/evals/score.ts`
- Modify: `src/evals/score.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/evals/score.test.ts` (fixtures grounded in real golden facts — all unit "calendar days"):

```ts
import { scoreFactFaithfulness } from './score'

describe('scoreFactFaithfulness', () => {
  const ack = {
    key: 'acknowledgement_days',
    value: 15,
    unit: 'calendar days',
    citation: '10 CCR § 2695.5(e)(1)',
  }

  it('all facts present → score 1', () => {
    const r = scoreFactFaithfulness(
      'The insurer must acknowledge within 15 calendar days.',
      [ack],
    )
    expect(r.pass).toBe(true)
    expect(r.score).toBe(1)
  })

  it('single-fact contradiction (15 expected, answer says 40) → score 0', () => {
    const r = scoreFactFaithfulness(
      'The insurer must acknowledge within 40 calendar days.',
      [ack],
    )
    expect(r.score).toBe(0)
    expect(r.detail.contradicted).toContain('acknowledgement_days')
  })

  it('multi-fact: an omitted fact is MISSING, not a false contradiction', () => {
    // Real g-full-timeline-overview facts (all "calendar days"). Answer states the
    // other three correctly and OMITS acknowledgement — 15 is absent, but 40/30
    // belong to OTHER facts, so ack is missing, not contradicted.
    const facts = [
      ack,
      {
        key: 'begin_investigation_days',
        value: 15,
        unit: 'calendar days',
        citation: '10 CCR § 2695.5(e)(3)',
      },
      {
        key: 'accept_deny_days',
        value: 40,
        unit: 'calendar days',
        citation: '10 CCR § 2695.7(b)',
      },
      {
        key: 'payment_days',
        value: 30,
        unit: 'calendar days',
        citation: '10 CCR § 2695.7(h)',
      },
    ]
    const r = scoreFactFaithfulness(
      'Begin investigation within 15 calendar days, accept or deny within 40 calendar days, and pay within 30 calendar days.',
      facts,
    )
    expect(r.detail.contradicted).toHaveLength(0)
    expect(r.detail.missing).toContain('acknowledgement_days')
    expect(r.score).toBeCloseTo(3 / 4, 5)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: FAIL — `scoreFactFaithfulness is not a function`.

- [ ] **Step 3: Implement metric C**

Add `import type { ExpectedFact } from './schema'` to the top of `src/evals/score.ts` (its first `./schema` import), then append:

```ts
/** Numbers stated with a "days" unit in the answer (the corpus's only fact
 *  unit). Matches "15 calendar days", "40 days", "thirty (30) days", etc. */
function statedDayValues(answer: string): Set<number> {
  const out = new Set<number>()
  const re = /(\d+)\s*(?:calendar|business|working)?\s*days?\b/gi
  for (const m of answer.matchAll(re)) out.add(Number(m[1]))
  return out
}

function factPresent(answer: string, fact: ExpectedFact): boolean {
  if (typeof fact.value === 'number') {
    return statedDayValues(answer).has(fact.value)
  }
  return answer.toLowerCase().includes(String(fact.value).toLowerCase())
}

/**
 * Metric C (centerpiece) — a HIGH-PRECISION contradiction detector, NOT a
 * complete factuality evaluator. For each expectedFact: `present` when its
 * value+unit appears; `contradicted` (bounded heuristic) when the value is
 * ABSENT and a different same-unit value appears that is NOT another fact's
 * value (so a legit multi-fact answer never false-positives). Graded:
 * contradiction → 0; else present/total.
 */
export function scoreFactFaithfulness(
  answer: string,
  facts: ExpectedFact[],
  threshold: number = DEFAULT_THRESHOLDS.factFaithfulness,
): MetricScore & {
  detail: { present: string[]; missing: string[]; contradicted: string[] }
} {
  const numericFacts = facts.filter((f) => typeof f.value === 'number')
  const otherValues = (self: ExpectedFact) =>
    new Set(
      numericFacts.filter((f) => f !== self).map((f) => f.value as number),
    )
  const stated = statedDayValues(answer)

  const present: string[] = []
  const missing: string[] = []
  const contradicted: string[] = []

  for (const f of facts) {
    if (factPresent(answer, f)) {
      present.push(f.key)
      continue
    }
    const others = otherValues(f)
    const conflicting =
      typeof f.value === 'number' &&
      [...stated].some((n) => n !== f.value && !others.has(n))
    if (conflicting) contradicted.push(f.key)
    else missing.push(f.key)
  }

  const score =
    facts.length === 0
      ? 1
      : contradicted.length > 0
        ? 0
        : present.length / facts.length
  return {
    pass: score >= threshold,
    score,
    reason:
      contradicted.length > 0
        ? `contradicted facts: ${contradicted.join(', ')}`
        : `${present.length}/${facts.length} expected facts stated`,
    detail: { present, missing, contradicted },
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/score.ts src/evals/score.test.ts
git commit -m "$(printf 'feat(evals): metric C — fact-faithfulness contradiction detector\n\nBounded same-unit-different-value scan with an other-facts guard so legit\nmulti-fact answers do not false-positive; contradiction forces score 0.\nCatches the Cluster-C 40-vs-15 trap deterministically.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 8: Metric D — semantic faithfulness (Judge seam)

**Files:**

- Modify: `src/evals/score.ts`
- Modify: `src/evals/score.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/evals/score.test.ts`:

```ts
import { scoreSemanticFaithfulness } from './score'
import { FakeJudge } from './judge'

describe('scoreSemanticFaithfulness', () => {
  const claims: EvalClaim[] = [
    {
      text: 'The insurer must acknowledge a claim within fifteen calendar days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'acknowledge receipt of notice within fifteen calendar days',
      chunkId: 'c1',
    },
  ]

  it('passes when the judge entails every claim from its quote', async () => {
    const r = await scoreSemanticFaithfulness(claims, new FakeJudge())
    expect(r.pass).toBe(true)
    expect(r.score).toBe(1)
  })

  it('fails when the judge rejects a claim', async () => {
    const key = `${claims[0].text} ${claims[0].quote}`
    const r = await scoreSemanticFaithfulness(
      claims,
      new FakeJudge(new Map([[key, false]])),
    )
    expect(r.pass).toBe(false)
    expect(r.score).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: FAIL — `scoreSemanticFaithfulness is not a function`.

- [ ] **Step 3: Implement metric D**

Append to `src/evals/score.ts` (add the `Judge` type import):

```ts
// Add near the top:
// import type { Judge } from './judge'

/**
 * Metric D — open-ended claim↔evidence entailment via the Judge seam (the case
 * C's heuristic can't reach). Evidence = the claim's verified quote. FakeJudge
 * now; the real grader drops in next slice. The number stays illustrative until
 * then (recorded via the scorecard's judge id).
 */
export async function scoreSemanticFaithfulness(
  claims: EvalClaim[],
  judge: Judge,
  threshold: number = DEFAULT_THRESHOLDS.semanticFaithfulness,
): Promise<
  MetricScore & { detail: { citation: string; entailed: boolean }[] }
> {
  const detail = await Promise.all(
    claims.map(async (c) => ({
      citation: c.citation,
      entailed: await judge.entails({ claim: c.text, evidence: c.quote }),
    })),
  )
  const entailed = detail.filter((d) => d.entailed).length
  const score = detail.length === 0 ? 1 : entailed / detail.length
  return {
    pass: score >= threshold,
    score,
    reason: `${entailed}/${detail.length} claims entailed by their quote (${judge.id})`,
    detail,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/score.ts src/evals/score.test.ts
git commit -m "$(printf 'feat(evals): metric D — semantic faithfulness via Judge seam\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 9: Metrics E (refusal) + F (retrieval diagnostic)

**Files:**

- Modify: `src/evals/score.ts`
- Modify: `src/evals/score.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/evals/score.test.ts`:

```ts
import { classifyRefusal, scoreRetrieval } from './score'
import type { GoldenOutput } from './schema'

const answered: GoldenOutput['answer'] = {
  kind: 'answered',
  text: 'a',
  claims: [
    { text: 'a', citation: '10 CCR § 2695.5(e)(1)', quote: 'q', chunkId: 'c' },
  ],
}
const refused: GoldenOutput['answer'] = {
  kind: 'refused',
  reason: 'no_verified_claims',
}

describe('classifyRefusal', () => {
  it('labels the four cells', () => {
    expect(classifyRefusal('answer', answered)).toBe('true-answer')
    expect(classifyRefusal('answer', refused)).toBe('over-refused')
    expect(classifyRefusal('refuse', refused)).toBe('true-refusal')
    expect(classifyRefusal('refuse', answered)).toBe('should-have-refused')
  })
})

describe('scoreRetrieval', () => {
  const passage = (citation: string) => ({
    chunkId: 'c',
    citation,
    heading: null,
    text: 't',
    rerankScore: 0,
    sourceUrl: 'https://example.test',
  })

  it('citationRecall + MRR over required citations (rank-1 hit)', () => {
    const r = scoreRetrieval(
      [passage('10 CCR § 2695.5(e)(1)'), passage('10 CCR § 2695.10(a)')],
      ['10 CCR § 2695.5(e)'], // covered by the descendant at rank 1
    )
    expect(r.citationRecall).toBe(1)
    expect(r.citationMrr).toBe(1)
  })

  it('records a miss as recall 0 / MRR 0', () => {
    const r = scoreRetrieval(
      [passage('10 CCR § 2695.10(a)')],
      ['10 CCR § 2695.7(b)'],
    )
    expect(r.citationRecall).toBe(0)
    expect(r.citationMrr).toBe(0)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: FAIL — `classifyRefusal is not a function`.

- [ ] **Step 3: Implement E + F**

Add `import type { GoldenOutput } from './schema'` to the top of `src/evals/score.ts`, then append:

```ts
/** A captured passage (the shape `passageSchema` validates). */
export type EvalPassage = {
  chunkId: string
  citation: string
  heading: string | null
  text: string
  rerankScore: number
  sourceUrl: string
}

export type RefusalOutcome =
  | 'true-answer'
  | 'over-refused'
  | 'true-refusal'
  | 'should-have-refused'

/** Metric E (per item) — expected behavior vs. actual, refuse as the positive
 *  class (so over-refusal — the dominant cluster — surfaces as low precision). */
export function classifyRefusal(
  expected: 'answer' | 'refuse',
  answer: GoldenOutput['answer'],
): RefusalOutcome {
  const refused = answer.kind === 'refused'
  if (expected === 'refuse')
    return refused ? 'true-refusal' : 'should-have-refused'
  return refused ? 'over-refused' : 'true-answer'
}

/**
 * Metric F (diagnostic; separable retrieval signal) — were the required
 * citations retrieved, and at what rank? A passage covers R when its citation is
 * R or a subsection-descendant of R. Likely to graduate to a headline metric.
 */
export function scoreRetrieval(
  passages: EvalPassage[],
  requiredCitations: string[],
): {
  citationRecall: number
  citationMrr: number
  ranks: Record<string, number | null>
} {
  const required = [...new Set(requiredCitations.map(canonicalCitation))]
  const cites = passages.map((p) => canonicalCitation(p.citation))
  const ranks: Record<string, number | null> = {}
  for (const r of required) {
    const idx = cites.findIndex((a) => a === r || isCitationWithin(a, r))
    ranks[r] = idx < 0 ? null : idx + 1
  }
  const found = required.filter((r) => ranks[r] !== null)
  const citationRecall =
    required.length === 0 ? 1 : found.length / required.length
  const citationMrr =
    required.length === 0
      ? 1
      : required.reduce((s, r) => s + (ranks[r] ? 1 / ranks[r]! : 0), 0) /
        required.length
  return { citationRecall, citationMrr, ranks }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/score.ts src/evals/score.test.ts
git commit -m "$(printf 'feat(evals): metrics E (refusal correctness) + F (retrieval diagnostic)\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 10: `scoreGoldenSet` aggregate → layer-grouped `Scorecard`

**Files:**

- Modify: `src/evals/score.ts`
- Modify: `src/evals/score.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `src/evals/score.test.ts`:

```ts
import { scoreGoldenSet } from './score'
import type { GoldenItem, NoAnswerItem } from './schema'

describe('scoreGoldenSet', () => {
  const goldenItem: GoldenItem = {
    id: 'g-ack',
    question: 'ack?',
    expectedBehavior: 'answer',
    referenceAnswer: 'within 15 calendar days',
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
  }
  const noAnswerItem: NoAnswerItem = {
    id: 'na-ny',
    question: 'NY reg?',
    expectedBehavior: 'refuse',
    refusalRationale: 'out of corpus',
    outOfScopeKind: 'other-state',
  }
  const corpusText = new Map([
    [
      '10 CCR § 2695.5(e)(1)',
      'acknowledge receipt of notice within fifteen (15) calendar days',
    ],
  ])

  it('aggregates into retrieval/generation/refusal groups', async () => {
    const outputs = [
      {
        id: 'g-ack',
        question: 'ack?',
        answer: {
          kind: 'answered' as const,
          text: 'The insurer must acknowledge within 15 calendar days.',
          claims: [
            {
              text: 'The insurer must acknowledge within 15 calendar days.',
              citation: '10 CCR § 2695.5(e)(1)',
              quote:
                'acknowledge receipt of notice within fifteen (15) calendar days',
              chunkId: 'c1',
            },
          ],
        },
        passages: [
          {
            chunkId: 'c1',
            citation: '10 CCR § 2695.5(e)(1)',
            heading: null,
            text: 't',
            rerankScore: 1,
            sourceUrl: 'https://x.test',
          },
        ],
      },
      {
        id: 'na-ny',
        question: 'NY reg?',
        answer: { kind: 'refused' as const, reason: 'no_retrieval' as const },
        passages: [],
      },
    ]
    const card = await scoreGoldenSet(outputs, [goldenItem], [noAnswerItem], {
      corpusText,
      judge: new FakeJudge(),
    })
    expect(card.refusal.precision).toBe(1) // no over-refusals, the na item refused
    expect(card.refusal.recall).toBe(1)
    expect(card.generation.factFaithfulness).toBe(1)
    expect(card.generation.citationValidity).toBe(1)
    expect(card.retrieval.citationRecall).toBe(1)
    expect(card.counts).toMatchObject({
      answerable: 1,
      noAnswer: 1,
      answered: 1,
      refused: 1,
    })
    expect(card.items).toHaveLength(2)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: FAIL — `scoreGoldenSet is not a function`.

- [ ] **Step 3: Implement the aggregate**

Add `import type { GoldenItem, NoAnswerItem } from './schema'` to the top of `src/evals/score.ts` (joining the `GoldenOutput` import from Task 9). Then append — `meanOr1` lives here, with its only caller:

```ts
/** Mean of a numeric list, or 1 for an empty list (vacuously satisfied). */
function meanOr1(xs: number[]): number {
  return xs.length === 0 ? 1 : xs.reduce((a, b) => a + b, 0) / xs.length
}

export type ItemScore = {
  id: string
  expected: 'answer' | 'refuse'
  outcome: RefusalOutcome
  citationSpan?: MetricScore
  citationAccuracy?: MetricScore
  factFaithfulness?: MetricScore
  semanticFaithfulness?: MetricScore
  retrieval?: { citationRecall: number; citationMrr: number }
}

export type Scorecard = {
  retrieval: { citationRecall: number; citationMrr: number }
  generation: {
    citationValidity: number
    citationAccuracy: number
    factFaithfulness: number
    semanticFaithfulness: number
  }
  refusal: { precision: number; recall: number }
  counts: {
    answerable: number
    noAnswer: number
    answered: number
    refused: number
    overRefused: number
    shouldHaveRefused: number
  }
  judge: string
  items: ItemScore[]
}

export type ScoreDeps = { corpusText: Map<string, string>; judge: Judge }

/**
 * Score every captured output against the golden + no-answer sets and aggregate
 * into a layer-grouped scorecard (retrieve → generate → refuse guard). A–D mean
 * over ANSWERED answerable items only (a refused answerable item is an E
 * failure, not an A–D zero — layers don't contaminate); F means over ALL
 * answerable items (retrieval ran regardless of the answer).
 */
export async function scoreGoldenSet(
  outputs: GoldenOutput[],
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
  deps: ScoreDeps,
): Promise<Scorecard> {
  const goldenById = new Map(golden.map((g) => [g.id, g]))
  const noAnswerById = new Map(noAnswer.map((n) => [n.id, n]))
  const items: ItemScore[] = []

  const spanS: number[] = []
  const accS: number[] = []
  const factS: number[] = []
  const semS: number[] = []
  const recallS: number[] = []
  const mrrS: number[] = []

  for (const out of outputs) {
    const g = goldenById.get(out.id)
    const n = noAnswerById.get(out.id)
    if (!g && !n) continue
    const expected: 'answer' | 'refuse' = g ? 'answer' : 'refuse'
    const outcome = classifyRefusal(expected, out.answer)
    const item: ItemScore = { id: out.id, expected, outcome }

    if (g) {
      const f = scoreRetrieval(out.passages, g.requiredCitations)
      item.retrieval = {
        citationRecall: f.citationRecall,
        citationMrr: f.citationMrr,
      }
      recallS.push(f.citationRecall)
      mrrS.push(f.citationMrr)

      if (out.answer.kind === 'answered') {
        const claims = out.answer.claims
        const a = scoreCitationSpan(claims, deps.corpusText)
        const b = scoreCitationAccuracy(claims, g.requiredCitations)
        const c = scoreFactFaithfulness(out.answer.text, g.expectedFacts ?? [])
        const d = await scoreSemanticFaithfulness(claims, deps.judge)
        item.citationSpan = a
        item.citationAccuracy = b
        item.factFaithfulness = c
        item.semanticFaithfulness = d
        spanS.push(a.score)
        accS.push(b.score)
        factS.push(c.score)
        semS.push(d.score)
      }
    }
    items.push(item)
  }

  const outcomes = items.map((i) => i.outcome)
  const count = (o: RefusalOutcome) => outcomes.filter((x) => x === o).length
  const tp = count('true-refusal')
  const fp = count('over-refused')
  const fn = count('should-have-refused')

  return {
    retrieval: { citationRecall: meanOr1(recallS), citationMrr: meanOr1(mrrS) },
    generation: {
      citationValidity: meanOr1(spanS),
      citationAccuracy: meanOr1(accS),
      factFaithfulness: meanOr1(factS),
      semanticFaithfulness: meanOr1(semS),
    },
    refusal: {
      precision: tp + fp === 0 ? 1 : tp / (tp + fp),
      recall: tp + fn === 0 ? 1 : tp / (tp + fn),
    },
    counts: {
      answerable: items.filter((i) => i.expected === 'answer').length,
      noAnswer: items.filter((i) => i.expected === 'refuse').length,
      answered: outputs.filter((o) => o.answer.kind === 'answered').length,
      refused: outputs.filter((o) => o.answer.kind === 'refused').length,
      overRefused: fp,
      shouldHaveRefused: fn,
    },
    judge: deps.judge.id,
    items,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/score.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/score.ts src/evals/score.test.ts
git commit -m "$(printf 'feat(evals): scoreGoldenSet — layer-grouped Scorecard aggregate\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 11: `loadGoldenOutputs` loader + barrel exports

(`goldenOutputSchema` already landed in Task 4.)

**Files:**

- Modify: `src/evals/load.ts`
- Modify: `src/evals/index.ts`
- Create: `src/evals/load-outputs.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/evals/load-outputs.test.ts`:

```ts
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadGoldenOutputs } from './load'

describe('loadGoldenOutputs', () => {
  it('parses an ndjson file, skipping blank lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'icc-outputs-'))
    const path = join(dir, 'outputs.ndjson')
    const lines = [
      JSON.stringify({
        id: 'g-ack',
        question: 'ack?',
        answer: {
          kind: 'answered',
          text: 'within 15 days',
          claims: [
            {
              text: 'within 15 days',
              citation: '10 CCR § 2695.5(e)(1)',
              quote: 'q',
              chunkId: 'c',
            },
          ],
        },
        passages: [],
      }),
      '',
      JSON.stringify({
        id: 'na-ny',
        question: 'NY?',
        answer: { kind: 'refused', reason: 'no_retrieval' },
        passages: [],
      }),
    ]
    writeFileSync(path, lines.join('\n') + '\n')
    const out = loadGoldenOutputs(path)
    expect(out.map((o) => o.id)).toEqual(['g-ack', 'na-ny'])
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/evals/load-outputs.test.ts`
Expected: FAIL — `loadGoldenOutputs is not a function`.

- [ ] **Step 3: Add the ndjson loader**

In `src/evals/load.ts`, add `goldenOutputSchema` to the schema imports and `GoldenOutput` to the type imports (both from `./schema`), then append:

```ts
const goldenOutputsPath = () =>
  join(process.cwd(), 'evals', 'golden', 'outputs.ndjson')

export function loadGoldenOutputs(path = goldenOutputsPath()): GoldenOutput[] {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim().length > 0)
    .map((line) => goldenOutputSchema.parse(JSON.parse(line)))
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/evals/load-outputs.test.ts`
Expected: PASS.

- [ ] **Step 5: Barrel-export the pure scorer surfaces**

In `src/evals/index.ts`, add to the value exports:

```ts
export {
  DEFAULT_THRESHOLDS,
  canonicalCitation,
  isCitationWithin,
  scoreCitationSpan,
  scoreCitationAccuracy,
  scoreFactFaithfulness,
  scoreSemanticFaithfulness,
  classifyRefusal,
  scoreRetrieval,
  scoreGoldenSet,
} from './score'
export { FakeJudge } from './judge'
```

and to the type exports:

```ts
export type {
  MetricScore,
  EvalClaim,
  EvalPassage,
  RefusalOutcome,
  ItemScore,
  Scorecard,
  ScoreDeps,
} from './score'
export type { Judge } from './judge'
export type { GoldenOutput } from './schema'
```

- [ ] **Step 6: Run the loader test + a barrel typecheck**

Run: `pnpm exec vitest run src/evals/load-outputs.test.ts && pnpm run typecheck`
Expected: PASS — loader test green, `tsc --noEmit` clean.

- [ ] **Step 7: Commit**

```bash
git add src/evals/load.ts src/evals/index.ts src/evals/load-outputs.test.ts
git commit -m "$(printf 'feat(evals): loadGoldenOutputs loader + barrel-export scorers\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 12: The `eval:score` CLI

**Files:**

- Create: `src/evals/eval-score.ts`
- Modify: `package.json`

- [ ] **Step 1: Implement the CLI**

Create `src/evals/eval-score.ts` (modeled on `capture-traces.ts`; node-only, NOT barrel-exported):

```ts
import { execSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  answerQuestion,
  generateAnswer,
  nodePool,
  retrieve,
  selectEmbedder,
  selectGenerator,
  selectLoopReasoner,
  selectReranker,
} from '#/retrieval'
import type { GroundedAnswer } from '#/retrieval'
import { scoreGoldenSet } from './score'
import { FakeJudge } from './judge'
import type { GoldenOutput } from './schema'
import { loadCorpusText, loadGolden, loadNoAnswer } from './load'

/** Project the pipeline answer into the GoldenOutput answer shape (flatten the
 *  answered text to `text`, mirroring capture.ts). */
function projectAnswer(a: GroundedAnswer): GoldenOutput['answer'] {
  if (a.kind === 'refused')
    return { kind: 'refused', reason: a.reason, detail: a.detail }
  return { kind: 'answered', text: a.answer, claims: a.claims }
}

// CLI entry: `pnpm run eval:score`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const pool = nodePool()
  try {
    const embedder = selectEmbedder()
    const reranker = selectReranker()
    const generator = selectGenerator()
    const reasoner = selectLoopReasoner()

    const golden = loadGolden().items
    const noAnswer = loadNoAnswer().items
    const all = [
      ...golden.map((g) => ({ id: g.id, question: g.question })),
      ...noAnswer.map((n) => ({ id: n.id, question: n.question })),
    ]

    const run = (q: string) =>
      answerQuestion(q, {
        retrieve: (query) => retrieve(pool, { embedder, reranker }, query),
        generate: (query, hits) => generateAnswer(query, hits, { generator }),
        reasoner,
      })

    const outputs: GoldenOutput[] = []
    for (const { id, question } of all) {
      const r = await run(question)
      outputs.push({
        id,
        question,
        answer: projectAnswer(r.answer),
        passages: r.passages,
        route: { ...r.route, iterations: r.iterations },
      })
    }

    const outPath = join(process.cwd(), 'evals', 'golden', 'outputs.ndjson')
    writeFileSync(
      outPath,
      outputs.map((o) => JSON.stringify(o)).join('\n') + '\n',
    )

    const card = await scoreGoldenSet(outputs, golden, noAnswer, {
      corpusText: loadCorpusText(),
      judge: new FakeJudge(),
    })
    const cardPath = join(process.cwd(), 'evals', 'golden', 'scorecard.json')
    writeFileSync(cardPath, JSON.stringify(card, null, 2) + '\n')

    const commit = execSync('git rev-parse --short HEAD').toString().trim()
    console.log(`scored ${outputs.length} outputs @ ${commit} → ${cardPath}`)
    console.log(
      `retrieval: recall ${card.retrieval.citationRecall.toFixed(2)} mrr ${card.retrieval.citationMrr.toFixed(2)} | ` +
        `generation: span ${card.generation.citationValidity.toFixed(2)} cite ${card.generation.citationAccuracy.toFixed(2)} fact ${card.generation.factFaithfulness.toFixed(2)} sem ${card.generation.semanticFaithfulness.toFixed(2)} (${card.judge}) | ` +
        `refusal: precision ${card.refusal.precision.toFixed(2)} recall ${card.refusal.recall.toFixed(2)}`,
    )
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 2: Add the package.json script**

In `package.json` `scripts`, after `"eval:mine"`, add:

```json
"eval:score": "tsx src/evals/eval-score.ts",
```

- [ ] **Step 3: Verify it runs offline (fake adapters, wiring only)**

Run: `FAKE_AI=1 EMBEDDER=fake RERANKER=fake GENERATOR=fake LOOP_REASONER=fake pnpm run eval:score`
Expected: the local `icc-hitl-pg` store must be up + fake-indexed (`pnpm run db:setup`). It prints a `retrieval … | generation … | refusal …` line and writes `evals/golden/scorecard.json` + `evals/golden/outputs.ndjson`. (Numbers are illustrative on fakes — this step only proves the harness wires end-to-end. If the DB isn't available in this environment, note that and rely on Task 13's unit-test gate; the real scorecard is produced by the human running this with `CLOUDFLARE_*` creds.)

- [ ] **Step 4: Typecheck**

Run: `pnpm run typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/evals/eval-score.ts package.json
git commit -m "$(printf 'feat(evals): eval:score CLI — capture golden outputs then score\n\nReal adapters (creds-gated, like eval:capture) or FAKE_AI offline. Writes\noutputs.ndjson + scorecard.json; FakeJudge until the Gemini grader lands.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Task 13: Docs + final gate

**Files:**

- Modify: `README.md`, `CLAUDE.md`, `DECISIONS.md`, `docs/evals.md`, `evals/golden/README.md`

- [ ] **Step 1: README roadmap + local-dev**

In `README.md`, check the roadmap item (line ~111):

```md
- [x] Faithfulness + citation-span metrics
```

And after the `validate:golden` description (near line 147), add:

```md
`pnpm run eval:score` runs the golden + no-answer questions through the full pipeline (real adapters, or `FAKE_AI=1` + `*=fake` offline), captures each output to `evals/golden/outputs.ndjson`, and writes a layer-grouped `evals/golden/scorecard.json` (retrieval citation recall/MRR · generation citation-validity/accuracy/fact/semantic · refusal precision/recall). The deterministic scorers are CI-tested on fixtures; the live capture is creds-gated like `eval:capture`. The semantic-faithfulness number uses `FakeJudge` until the Promptfoo slice wires the real grader.
```

- [ ] **Step 2: CLAUDE.md status line**

In `CLAUDE.md`, update the M3 status sentence to record the scorers landing: append a sentence noting the **faithfulness/citation-span scorers** slice landed (`src/evals/score.ts` + `judge.ts`, the `#/shared` `text-match` extraction, the layer-grouped `Scorecard`, `eval:score`), and that the **Promptfoo CI gate + real Gemini judge + naive-vs-full before/after delta** remain the next slice. Add `eval:score` to the commands list beside `validate:golden`.

- [ ] **Step 3: DECISIONS.md D5 note**

In `DECISIONS.md` under D5, append a dated paragraph:

```md
**Metrics/scorers landed (2026-06-13).** The faithfulness + citation-span scorers landed (`src/evals/score.ts`, `judge.ts`): six metrics grouped retrieval/generation/refusal — citation-span validity (vs. enacted corpus text), citation accuracy (precision/recall/F1, directional coverage), fact-faithfulness (a high-precision same-unit contradiction detector encoding the Cluster-C 40-vs-15 trap), semantic faithfulness behind a narrow `Judge` seam (`FakeJudge` now; Gemini deferred), refusal precision/recall, and a citation-centric retrieval diagnostic. A `#/shared` `text-match` fold is shared by the pipeline guard and the span scorer so they can never disagree. Pass thresholds are centralized (`DEFAULT_THRESHOLDS`) and Promptfoo/D5-overridable — scorers own the continuous score, the gate owns the cutoff. `eval:score` captures golden outputs (creds-gated) → a layer-grouped `scorecard.json`. **Remaining next slice:** the Promptfoo CI gate, the real Gemini judge, and the measured naive→full before/after delta; committed score artifacts stay small (Langfuse is the at-scale store, D14).
```

- [ ] **Step 4: docs/evals.md + golden README**

In `docs/evals.md`, under "Metrics", add a line pointing at the implementation: the metrics are implemented as pure scorers in `src/evals/score.ts` (faithfulness via `expectedFacts` + the `Judge` seam; citation accuracy via citation-span checking against enacted corpus text), aggregated by `scoreGoldenSet` into a layer-grouped scorecard; the Promptfoo CI gate wraps them next.

In `evals/golden/README.md`, add a short "Scoring" section: `eval:score` produces `outputs.ndjson` (captured pipeline outputs) + `scorecard.json` (layer-grouped). Note metric B's **directional coverage** rule for annotators: a required citation is covered only by an answer citation that is **as-specific-or-more** (equal or a subsection descendant); citing a broader/parent section does not cover a specific required subsection.

- [ ] **Step 5: Run the full gate**

Run: `pnpm check`
Expected: PASS — typecheck + lint + format:check + test all green. If `format:check` flags the new files, run `pnpm run format` and re-run `pnpm check`.

- [ ] **Step 6: Commit**

```bash
git add README.md CLAUDE.md DECISIONS.md docs/evals.md evals/golden/README.md
git commit -m "$(printf 'docs(m3): record faithfulness + citation-span metrics slice\n\nRoadmap check, CLAUDE.md status, DECISIONS D5 note, evals docs + golden\nREADME scoring/coverage-semantics note.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

## Self-Review

**1. Spec coverage** (each spec section → a task):

- Pure scorers in `#/evals`, barrel-exported → Tasks 4–11.
- Narrow `Judge` seam + `FakeJudge` → Task 3.
- `scoreGoldenSet` → layer-grouped `Scorecard` → Task 10.
- `eval:score` CLI (capture → score; creds-gated; `FAKE_AI` offline) → Task 12.
- `#/shared` text-match extraction (minimum surface; `verifyClaims` unchanged) → Task 1.
- Fixture-driven unit tests (CI-safe) → every task.
- Metric A vs ENACTED CORPUS TEXT → Tasks 2 + 5.
- Metric B precision/recall + directional coverage → Task 6.
- Metric C graded, contradiction=0, high-precision bounded heuristic, multi-fact guard → Task 7.
- Metric D narrow entailment seam → Task 8.
- Metric E refusal precision/recall first-class → Tasks 9 + 10.
- Metric F citation-named retrieval diagnostic → Tasks 9 + 10.
- Threshold policy (centralized, overridable; scorer owns score) → Task 4 (`DEFAULT_THRESHOLDS`), used in 5–10.
- Committed `outputs.ndjson` + `scorecard.json` → Task 12.
- Doc updates (README/CLAUDE/DECISIONS/evals/golden) + Langfuse-at-scale note → Task 13.

Out-of-scope items (Promptfoo gate, real judge, before/after delta) are correctly NOT tasked.

**2. Placeholder scan:** No "TBD"/"add error handling"/"similar to Task N". Every code step shows the full code. The one conditional is Task 12 Step 3 (DB may be absent in this environment) — handled explicitly with a fallback to the unit-test gate, not a placeholder.

**3. Type consistency:** `MetricScore`, `EvalClaim`, `EvalPassage`, `GoldenOutput` (with `answer.text`), `RefusalOutcome`, `ItemScore`, `Scorecard`, `ScoreDeps`, `Judge`, `DEFAULT_THRESHOLDS` are defined once (Tasks 3/4/9/10/11) and referenced with the same names/shapes everywhere. `scoreGoldenSet` consumes `GoldenItem.expectedFacts ?? []`, `out.answer.text`, `out.answer.claims`, `out.passages` — all matching the schemas reused in Task 11. `canonicalCitation`/`isCitationWithin` defined in Task 4 are reused by B, F, and the corpus-text keys (Task 2).

---

## Execution Handoff

Plan complete. Two execution options:

1. **Subagent-Driven (recommended)** — a fresh subagent per task with two-stage review between tasks.
2. **Inline Execution** — execute tasks in this session with checkpoints for review.

Which approach?

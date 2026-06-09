# Generation with section-level citations + refuse-if-unsupported guard — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a cheap-path generation layer that turns `retrieve()`'s `FusedHit[]` into a grounded, per-claim-cited answer — or a refusal — with a deterministic three-layer refuse-if-unsupported guard.

**Architecture:** A swappable `Generator` LLM adapter (fake / Workers AI) produces raw, unverified claims; everything that decides what the user sees (pre-gate, verification, drop-and-keep, compose) is deterministic, unit-tested code. The quote is the source of truth — verification locates each claim's quote inside the retrieved passages, snaps it to the exact source substring, and derives the authoritative citation from where the quote actually lives. Mirrors the existing `embedder`/`reranker` adapter + `retrieve()` orchestrator split.

**Tech Stack:** TypeScript (ESM, `tsx` for CLI), Zod v4 (parsing/validation), Vitest (`vi.stubGlobal` for fetch mocks, Testcontainers pgvector for e2e), Cloudflare Workers AI REST (`POST /accounts/{id}/ai/run/{model}` with `response_format: json_schema`).

**Spec:** [docs/superpowers/specs/2026-06-09-generation-citations-refuse-guard-design.md](../specs/2026-06-09-generation-citations-refuse-guard-design.md)

**Branch:** `m1-generate-citations-refuse-guard` (already created off `main`; the spec is committed there).

**Conventions to follow:**

- Tests live alongside source as `*.test.ts`. Within-domain imports are relative (`../retrieve/rrf`); never import `#/retrieval/<internal>` (D8 lint boundary).
- After each task, the commit body ends with `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`.
- The canonical gate is `pnpm check` (typecheck + lint + format:check + test). Run `pnpm run format` before committing to satisfy `format:check`.

---

## File structure

```
src/retrieval/generate/
  types.ts            # Task 1 — contract types + DEFAULT_GENERATE_PARAMS
  verify.ts           # Task 2 — normalizeWithMap, verifyClaims (deterministic teeth)
  verify.test.ts
  fake.ts             # Task 3 — FakeGenerator (modes: happy / refuse / badQuote)
  fake.test.ts
  generate.ts         # Task 4 — generateAnswer() orchestrator + 3-layer guard
  generate.test.ts
  workers-ai.ts       # Task 5 — WorkersAiGenerator + parseGeneration + buildMessages
  workers-ai.test.ts
  generate.e2e.test.ts# Task 7 — Testcontainers + all fakes, index→retrieve→generate
src/retrieval/answer-query.ts   # Task 6 — formatAnswer() + CLI entry
src/retrieval/providers.ts      # Task 6 — add selectGenerator()  (MODIFY)
src/retrieval/index.ts          # Task 6 — barrel re-exports          (MODIFY)
package.json                    # Task 6 — add answer:query script    (MODIFY)
README.md / CLAUDE.md           # Task 8 — roadmap checkbox + commands (MODIFY)
```

---

### Task 1: Contract types

**Files:**

- Create: `src/retrieval/generate/types.ts`

- [ ] **Step 1: Write the types file**

```ts
// src/retrieval/generate/types.ts

/** One retrieved passage projected for generation + verification. `text` is the
 *  chunk body — what the model quotes from and what verification matches against. */
export type CitedPassage = {
  chunkId: string
  citation: string
  heading: string | null
  text: string
  rerankScore: number
}

/** Input the orchestrator hands the Generator. */
export type GenerationContext = {
  query: string
  passages: CitedPassage[]
}

/** A claim exactly as the model asserts it — UNVERIFIED. */
export type RawClaim = { text: string; citation: string; quote: string }

/** Raw Generator output — UNVERIFIED. */
export type RawGeneration =
  | { refused: false; claims: RawClaim[] }
  | { refused: true; reason: string }

/** The swappable LLM adapter. The only non-deterministic part of the slice. */
export interface Generator {
  readonly id: string
  generate(ctx: GenerationContext): Promise<RawGeneration>
}

/** A claim after the deterministic guard. `citation`/`chunkId` are derived from
 *  the passage where `quote` was located, not trusted from the model. */
export type GroundedClaim = {
  text: string
  citation: string
  quote: string
  chunkId: string
}

export type RefusalReason =
  | 'no_retrieval'
  | 'below_relevance_floor'
  | 'model_refused'
  | 'no_verified_claims'

/** Final product. */
export type GroundedAnswer =
  | { kind: 'answered'; answer: string; claims: GroundedClaim[] }
  | { kind: 'refused'; reason: RefusalReason; detail?: string }

export type GenerateParams = {
  /** Min top rerankScore to attempt generation. PLACEHOLDER — D5-tunable.
   *  0 keeps the score branch dormant until calibrated, so the cheap path
   *  never refuses on an uncalibrated threshold; only empty retrieval refuses. */
  relevanceFloor: number
  /** How many ranked hits to pass as passages. */
  contextTopN: number
  /** Min normalized quote length (chars) to count as support. */
  minQuoteChars: number
}

export const DEFAULT_GENERATE_PARAMS: GenerateParams = {
  relevanceFloor: 0,
  contextTopN: 8,
  minQuoteChars: 12,
}
```

- [ ] **Step 2: Verify it typechecks**

Run: `pnpm run typecheck`
Expected: PASS (no errors).

- [ ] **Step 3: Commit**

```bash
pnpm run format
git add src/retrieval/generate/types.ts
git commit -m "$(printf 'feat(generate): generation contract types\n\nCitedPassage, GenerationContext, RawGeneration, Generator, GroundedAnswer,\nGroundedClaim, RefusalReason, GenerateParams + placeholder defaults.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 2: Quote verification (deterministic teeth)

**Files:**

- Create: `src/retrieval/generate/verify.ts`
- Test: `src/retrieval/generate/verify.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/retrieval/generate/verify.test.ts
import { describe, expect, it } from 'vitest'
import type { CitedPassage, RawClaim } from './types'
import { verifyClaims } from './verify'

function passage(over: Partial<CitedPassage> = {}): CitedPassage {
  return {
    chunkId: 'c1',
    citation: 'Cal. Ins. Code § 790.03(a)',
    heading: null,
    text: 'The insurer shall acknowledge receipt of the communication.',
    rerankScore: 1,
    ...over,
  }
}
function claim(over: Partial<RawClaim> = {}): RawClaim {
  return {
    text: 'Insurers must acknowledge receipt.',
    citation: 'Cal. Ins. Code § 790.03(a)',
    quote: 'The insurer shall acknowledge receipt',
    ...over,
  }
}

describe('verifyClaims', () => {
  it('keeps a claim whose quote is an exact substring, snapping to source casing', () => {
    const out = verifyClaims(
      [claim({ quote: 'the INSURER shall   acknowledge' })],
      [passage()],
      12,
    )
    expect(out).toHaveLength(1)
    // snapped back to the exact original substring (original casing + spacing)
    expect(out[0].quote).toBe('The insurer shall acknowledge')
    expect(out[0].chunkId).toBe('c1')
    expect(out[0].text).toBe('Insurers must acknowledge receipt.')
  })

  it('derives citation from the passage where the quote lives, overriding the model', () => {
    const passages = [
      passage(),
      passage({
        chunkId: 'c2',
        citation: '10 CCR § 2695.7(b)',
        text: 'The insurer shall deny the claim in writing.',
      }),
    ]
    // model mislabels a §2695.7 quote as §790.03(a)
    const out = verifyClaims(
      [
        claim({
          quote: 'deny the claim in writing',
          citation: 'Cal. Ins. Code § 790.03(a)',
        }),
      ],
      passages,
      12,
    )
    expect(out[0].citation).toBe('10 CCR § 2695.7(b)')
    expect(out[0].chunkId).toBe('c2')
  })

  it('drops a claim whose quote is in no passage (hallucinated)', () => {
    const out = verifyClaims(
      [claim({ quote: 'the insurer shall pay treble damages' })],
      [passage()],
      12,
    )
    expect(out).toEqual([])
  })

  it('drops a claim whose normalized quote is shorter than minQuoteChars', () => {
    const out = verifyClaims([claim({ quote: 'the' })], [passage()], 12)
    expect(out).toEqual([])
  })

  it('tie-breaks duplicate quotes toward the model-asserted citation, else higher rerankScore', () => {
    const shared = 'the insurer shall act promptly'
    const passages = [
      passage({
        chunkId: 'lo',
        citation: '10 CCR § 2695.1',
        text: `Note: ${shared}.`,
        rerankScore: 0.1,
      }),
      passage({
        chunkId: 'hi',
        citation: '10 CCR § 2695.2',
        text: `Rule: ${shared}.`,
        rerankScore: 0.9,
      }),
    ]
    // no citation match → higher rerankScore wins
    const a = verifyClaims(
      [claim({ quote: shared, citation: 'no-match' })],
      passages,
      12,
    )
    expect(a[0].chunkId).toBe('hi')
    // citation match beats rerankScore
    const b = verifyClaims(
      [claim({ quote: shared, citation: '10 CCR § 2695.1' })],
      passages,
      12,
    )
    expect(b[0].chunkId).toBe('lo')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/generate/verify.test.ts`
Expected: FAIL — `verifyClaims` is not exported / module not found.

- [ ] **Step 3: Write the implementation**

```ts
// src/retrieval/generate/verify.ts
import type { CitedPassage, GroundedClaim, RawClaim } from './types'

/** Lower-case, fold smart quotes/dashes, collapse whitespace, trim. */
function normalize(s: string): string {
  return s
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Normalize while recording, for each normalized char, its index in the source.
 *  Only whitespace-collapse changes length; every kept char maps 1:1. */
function normalizeWithMap(s: string): { norm: string; map: number[] } {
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
    if (c === '‘' || c === '’' || c === '“' || c === '”') c = "'"
    else if (c === '–' || c === '—') c = '-'
    norm += c
    map.push(i)
    prevSpace = false
  }
  return { norm, map }
}

/**
 * The deterministic guard's teeth. For each raw claim, locate its quote inside
 * the passages (whitespace/case/punctuation-tolerant), snap it to the exact
 * source substring, and derive the authoritative citation/chunkId from the
 * passage where it was found. Claims whose quote is too short or located in no
 * passage are dropped (drop-and-keep).
 */
export function verifyClaims(
  claims: RawClaim[],
  passages: CitedPassage[],
  minQuoteChars: number,
): GroundedClaim[] {
  const indexed = passages.map((p) => ({ p, ...normalizeWithMap(p.text) }))
  const kept: GroundedClaim[] = []

  for (const claim of claims) {
    const nq = normalize(claim.quote)
    if (nq.length < minQuoteChars) continue

    const matches: { p: CitedPassage; map: number[]; idx: number }[] = []
    for (const cand of indexed) {
      const idx = cand.norm.indexOf(nq)
      if (idx >= 0) matches.push({ p: cand.p, map: cand.map, idx })
    }
    if (matches.length === 0) continue

    matches.sort((a, b) => {
      const aPref = a.p.citation === claim.citation ? 0 : 1
      const bPref = b.p.citation === claim.citation ? 0 : 1
      return aPref - bPref || b.p.rerankScore - a.p.rerankScore
    })

    const best = matches[0]
    const start = best.map[best.idx]
    const end = best.map[best.idx + nq.length - 1] + 1
    kept.push({
      text: claim.text,
      citation: best.p.citation,
      quote: best.p.text.slice(start, end),
      chunkId: best.p.chunkId,
    })
  }
  return kept
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/generate/verify.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
pnpm run format
git add src/retrieval/generate/verify.ts src/retrieval/generate/verify.test.ts
git commit -m "$(printf 'feat(generate): deterministic quote verification + snapping\n\nverifyClaims locates each claim quote in the retrieved passages\n(whitespace/case/punct-tolerant), snaps to the exact source substring,\nand derives the authoritative citation/chunkId from provenance.\nDrop-and-keep: too-short or unlocatable quotes are dropped.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 3: FakeGenerator

**Files:**

- Create: `src/retrieval/generate/fake.ts`
- Test: `src/retrieval/generate/fake.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/retrieval/generate/fake.test.ts
import { describe, expect, it } from 'vitest'
import type { GenerationContext } from './types'
import { FakeGenerator } from './fake'

const ctx: GenerationContext = {
  query: 'When must an insurer acknowledge a claim?',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'Upon receiving a communication the insurer shall respond within fifteen calendar days.',
      rerankScore: 0.9,
    },
  ],
}

describe('FakeGenerator', () => {
  it('happy mode: emits one claim quoting a real substring of the top passage', async () => {
    const g = new FakeGenerator()
    const out = await g.generate(ctx)
    expect(out.refused).toBe(false)
    if (out.refused) return
    expect(out.claims).toHaveLength(1)
    expect(out.claims[0].citation).toBe('10 CCR § 2695.5(e)(1)')
    // the quote is a verbatim prefix of the passage text, so verifyClaims will keep it
    expect(ctx.passages[0].text).toContain(out.claims[0].quote)
  })

  it('refuse mode: returns a refusal with a reason', async () => {
    const out = await new FakeGenerator({ mode: 'refuse' }).generate(ctx)
    expect(out).toEqual({ refused: true, reason: 'fake refusal' })
  })

  it('badQuote mode: emits a claim whose quote is absent from every passage', async () => {
    const out = await new FakeGenerator({ mode: 'badQuote' }).generate(ctx)
    expect(out.refused).toBe(false)
    if (out.refused) return
    expect(ctx.passages[0].text).not.toContain(out.claims[0].quote)
  })

  it('happy mode on empty passages: refuses (nothing to quote)', async () => {
    const out = await new FakeGenerator().generate({ query: 'q', passages: [] })
    expect(out).toEqual({ refused: true, reason: 'no passages' })
  })

  it('id reflects the mode', () => {
    expect(new FakeGenerator().id).toBe('fake-generator')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/generate/fake.test.ts`
Expected: FAIL — `FakeGenerator` not found.

- [ ] **Step 3: Write the implementation**

```ts
// src/retrieval/generate/fake.ts
import type { Generator, GenerationContext, RawGeneration } from './types'

export type FakeMode = 'happy' | 'refuse' | 'badQuote'

/**
 * Deterministic, credential-free Generator for CI/tests — the cred-free analog
 * of FakeEmbedder/FakeReranker. It performs NO reasoning; each mode drives one
 * branch of the orchestrator:
 *  - happy:    one claim quoting a verbatim prefix of the top passage (verifiable)
 *  - refuse:   an explicit model refusal
 *  - badQuote: a claim whose quote appears in no passage (fails verification)
 */
export class FakeGenerator implements Generator {
  readonly id = 'fake-generator'
  private readonly mode: FakeMode

  constructor(opts: { mode?: FakeMode } = {}) {
    this.mode = opts.mode ?? 'happy'
  }

  async generate(ctx: GenerationContext): Promise<RawGeneration> {
    if (this.mode === 'refuse') return { refused: true, reason: 'fake refusal' }
    const top = ctx.passages[0]
    if (!top) return { refused: true, reason: 'no passages' }

    if (this.mode === 'badQuote') {
      return {
        refused: false,
        claims: [
          {
            text: 'The insurer must pay treble damages.',
            citation: top.citation,
            quote: 'the insurer shall pay treble damages within zero days',
          },
        ],
      }
    }

    // happy: quote the first 8 words of the top passage — a verbatim prefix.
    const quote = top.text.split(/\s+/).slice(0, 8).join(' ')
    return {
      refused: false,
      claims: [
        {
          text: `Per ${top.citation}, ${quote}.`,
          citation: top.citation,
          quote,
        },
      ],
    }
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/generate/fake.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
pnpm run format
git add src/retrieval/generate/fake.ts src/retrieval/generate/fake.test.ts
git commit -m "$(printf 'feat(generate): FakeGenerator (happy/refuse/badQuote modes)\n\nDeterministic, credential-free Generator that drives each orchestrator\nbranch in CI. The cred-free analog of FakeEmbedder/FakeReranker.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 4: generateAnswer() orchestrator + three-layer guard

**Files:**

- Create: `src/retrieval/generate/generate.ts`
- Test: `src/retrieval/generate/generate.test.ts`

- [ ] **Step 1: Write the failing test**

```ts
// src/retrieval/generate/generate.test.ts
import { describe, expect, it } from 'vitest'
import type { FusedHit } from '../retrieve/rrf'
import type { RetrievedChunk } from '../store/types'
import type { Generator, GenerationContext, RawGeneration } from './types'
import { FakeGenerator } from './fake'
import { generateAnswer } from './generate'

function chunk(over: Partial<RetrievedChunk> = {}): RetrievedChunk {
  return {
    chunkId: 'c1',
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.5',
    subsectionPath: ['e', '1'],
    citation: '10 CCR § 2695.5(e)(1)',
    heading: null,
    contextPrefix: '10 CCR § 2695.5; subsection (e)(1):',
    body: 'Upon receiving a communication the insurer shall respond within fifteen calendar days.',
    charCount: 84,
    source: {
      url: 'https://example.test/2695.5',
      retrievedDate: '2026-06-06',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: '1',
    },
    ...over,
  }
}
function hit(
  over: Partial<FusedHit> = {},
  chunkOver: Partial<RetrievedChunk> = {},
): FusedHit {
  return {
    chunk: chunk(chunkOver),
    rank: 1,
    rerankScore: 0.9,
    rrfScore: 0.5,
    arms: ['dense'],
    ...over,
  }
}

const QUERY = 'When must an insurer acknowledge a claim?'

describe('generateAnswer', () => {
  it('answered: verified claims, citation/chunkId from provenance, answer = joined claim texts', async () => {
    const out = await generateAnswer(QUERY, [hit()], {
      generator: new FakeGenerator(),
    })
    expect(out.kind).toBe('answered')
    if (out.kind !== 'answered') return
    expect(out.claims).toHaveLength(1)
    expect(out.claims[0].chunkId).toBe('c1')
    expect(out.claims[0].citation).toBe('10 CCR § 2695.5(e)(1)')
    expect(out.answer).toBe(out.claims.map((c) => c.text).join(' '))
  })

  it('refuses no_retrieval on empty hits without calling the generator', async () => {
    let called = false
    const spy: Generator = {
      id: 's',
      async generate() {
        called = true
        return { refused: false, claims: [] }
      },
    }
    const out = await generateAnswer(QUERY, [], { generator: spy })
    expect(out).toEqual({ kind: 'refused', reason: 'no_retrieval' })
    expect(called).toBe(false)
  })

  it('refuses below_relevance_floor when the top rerankScore is under the floor', async () => {
    const out = await generateAnswer(
      QUERY,
      [hit({ rerankScore: 0.1 })],
      { generator: new FakeGenerator() },
      { relevanceFloor: 0.5 },
    )
    expect(out).toEqual({ kind: 'refused', reason: 'below_relevance_floor' })
  })

  it('passes through a model refusal as model_refused', async () => {
    const out = await generateAnswer(QUERY, [hit()], {
      generator: new FakeGenerator({ mode: 'refuse' }),
    })
    expect(out).toEqual({
      kind: 'refused',
      reason: 'model_refused',
      detail: 'fake refusal',
    })
  })

  it('drop-and-keep: drops the unverifiable claim, keeps the verified one', async () => {
    const mixed: Generator = {
      id: 'mixed',
      async generate(ctx: GenerationContext): Promise<RawGeneration> {
        const top = ctx.passages[0]
        return {
          refused: false,
          claims: [
            {
              text: 'Good claim.',
              citation: top.citation,
              quote: top.text.split(/\s+/).slice(0, 8).join(' '),
            },
            {
              text: 'Bad claim.',
              citation: top.citation,
              quote: 'this text is nowhere in any passage at all',
            },
          ],
        }
      },
    }
    const out = await generateAnswer(QUERY, [hit()], { generator: mixed })
    expect(out.kind).toBe('answered')
    if (out.kind !== 'answered') return
    expect(out.claims).toHaveLength(1)
    expect(out.answer).toBe('Good claim.')
  })

  it('refuses no_verified_claims when every claim fails verification', async () => {
    const out = await generateAnswer(QUERY, [hit()], {
      generator: new FakeGenerator({ mode: 'badQuote' }),
    })
    expect(out).toEqual({ kind: 'refused', reason: 'no_verified_claims' })
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/generate/generate.test.ts`
Expected: FAIL — `generateAnswer` not found.

- [ ] **Step 3: Write the implementation**

```ts
// src/retrieval/generate/generate.ts
import type { FusedHit } from '../retrieve/rrf'
import { verifyClaims } from './verify'
import {
  DEFAULT_GENERATE_PARAMS,
  type CitedPassage,
  type GenerateParams,
  type Generator,
  type GroundedAnswer,
} from './types'

export type GenerateDeps = { generator: Generator }

function toPassages(hits: FusedHit[], topN: number): CitedPassage[] {
  return hits.slice(0, topN).map((h) => ({
    chunkId: h.chunk.chunkId,
    citation: h.chunk.citation,
    heading: h.chunk.heading,
    text: h.chunk.body,
    rerankScore: h.rerankScore,
  }))
}

/**
 * Cheap-path generation (D3/D11): given the query + ranked hits, produce a
 * grounded, per-claim-cited answer or a refusal. Three-layer refuse guard:
 *   (1) pre-gate: no retrieval / below relevance floor (no LLM spend),
 *   (2) model-instructed refusal,
 *   (3) deterministic per-claim verification with drop-and-keep.
 * Operational failures (network/parse) throw from the Generator — they are NOT
 * refusals, keeping the refusal eval set uncontaminated.
 */
export async function generateAnswer(
  query: string,
  hits: FusedHit[],
  deps: GenerateDeps,
  params?: Partial<GenerateParams>,
): Promise<GroundedAnswer> {
  const p = { ...DEFAULT_GENERATE_PARAMS, ...params }

  // Layer 1 — pre-generation gate (no LLM spend).
  if (hits.length === 0) return { kind: 'refused', reason: 'no_retrieval' }
  const topScore = Math.max(...hits.map((h) => h.rerankScore))
  if (topScore < p.relevanceFloor) {
    return { kind: 'refused', reason: 'below_relevance_floor' }
  }

  const passages = toPassages(hits, p.contextTopN)
  const raw = await deps.generator.generate({ query, passages })

  // Layer 2 — model-instructed refusal.
  if (raw.refused)
    return { kind: 'refused', reason: 'model_refused', detail: raw.reason }

  // Layer 3 — deterministic verification + drop-and-keep.
  const claims = verifyClaims(raw.claims, passages, p.minQuoteChars)
  if (claims.length === 0)
    return { kind: 'refused', reason: 'no_verified_claims' }

  return {
    kind: 'answered',
    answer: claims.map((c) => c.text).join(' '),
    claims,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/generate/generate.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 5: Commit**

```bash
pnpm run format
git add src/retrieval/generate/generate.ts src/retrieval/generate/generate.test.ts
git commit -m "$(printf 'feat(generate): generateAnswer orchestrator + 3-layer refuse guard\n\nPre-gate (no_retrieval / below_relevance_floor) -> model refusal ->\ndeterministic verify with drop-and-keep. Answer composed from surviving\nclaims so it can never reference a dropped one. Operational failures throw,\nnever refuse.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 5: WorkersAiGenerator (REST adapter + parse/repair)

**Files:**

- Create: `src/retrieval/generate/workers-ai.ts`
- Test: `src/retrieval/generate/workers-ai.test.ts`

Reference: confirmed Workers AI shape — `POST https://api.cloudflare.com/client/v4/accounts/{id}/ai/run/{model}`, body `{ messages, response_format: { type: 'json_schema', json_schema }, max_tokens, temperature }`, response `{ result: { response } }` where `response` is the structured object (or a JSON string). Mirrors `reranker/workers-ai.ts`.

- [ ] **Step 1: Write the failing test**

```ts
// src/retrieval/generate/workers-ai.test.ts
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GenerationContext } from './types'
import { WorkersAiGenerator, parseGeneration } from './workers-ai'

const ctx: GenerationContext = {
  query: 'When must an insurer acknowledge a claim?',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: null,
      text: 'The insurer shall respond within fifteen calendar days.',
      rerankScore: 0.9,
    },
  ],
}
const okClaims = {
  refused: false,
  claims: [
    {
      text: 'Respond within 15 days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'within fifteen calendar days',
    },
  ],
}

function mockOnce(value: unknown, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => value,
    text: async () => JSON.stringify(value),
  }
}

describe('parseGeneration', () => {
  it('reads result.response as an object', () => {
    expect(parseGeneration({ result: { response: okClaims } })).toEqual(
      okClaims,
    )
  })
  it('reads result.response as a JSON string', () => {
    expect(
      parseGeneration({ result: { response: JSON.stringify(okClaims) } }),
    ).toEqual(okClaims)
  })
  it('normalizes a refusal', () => {
    expect(
      parseGeneration({
        result: { response: { refused: true, reason: 'no support' } },
      }),
    ).toEqual({ refused: true, reason: 'no support' })
  })
  it('defaults a missing refused field to an answer', () => {
    expect(
      parseGeneration({ result: { response: { claims: okClaims.claims } } }),
    ).toEqual(okClaims)
  })
  it('throws when there is no content', () => {
    expect(() => parseGeneration({})).toThrow(/no content/i)
  })
})

describe('WorkersAiGenerator', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('POSTs messages + json_schema response_format and returns parsed claims', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: okClaims } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    const out = await g.generate(ctx)
    expect(out).toEqual(okClaims)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [
      string,
      { headers: Record<string, string>; body: string },
    ]
    expect(url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct/ai/run/@cf/meta/llama-3.1-8b-instruct',
    )
    expect(init.headers.Authorization).toBe('Bearer tok')
    const body = JSON.parse(init.body)
    expect(body.response_format.type).toBe('json_schema')
    expect(Array.isArray(body.messages)).toBe(true)
    expect(JSON.stringify(body.messages)).toContain('10 CCR § 2695.5(e)(1)')
  })

  it('repairs once: retries after malformed output, then succeeds', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockOnce({ result: { response: 'not json {{' } }))
      .mockResolvedValueOnce(mockOnce({ result: { response: okClaims } }))
    vi.stubGlobal('fetch', fetchMock)
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    expect(await g.generate(ctx)).toEqual(okClaims)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws after persistent malformed output (two attempts)', async () => {
    const fetchMock = vi.fn(async () =>
      mockOnce({ result: { response: 'still not json {{' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    await expect(g.generate(ctx)).rejects.toThrow(/unparseable/i)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('throws on a non-OK response (operational failure, not a refusal)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockOnce('nope', false, 500)),
    )
    const g = new WorkersAiGenerator({ accountId: 'acct', apiToken: 'tok' })
    await expect(g.generate(ctx)).rejects.toThrow(/500/)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/generate/workers-ai.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write the implementation**

```ts
// src/retrieval/generate/workers-ai.ts
import { z } from 'zod'
import type { Generator, GenerationContext, RawGeneration } from './types'

export type WorkersAiGenResponse = {
  result?: { response?: unknown }
  response?: unknown
}

export type WorkersAiGenConfig = {
  accountId: string
  apiToken: string
  model?: string
}

const ClaimSchema = z.object({
  text: z.string().min(1),
  citation: z.string().min(1),
  quote: z.string().min(1),
})
const RawSchema = z.object({
  refused: z.boolean().default(false),
  reason: z.string().optional(),
  claims: z.array(ClaimSchema).default([]),
})

/** JSON schema sent as response_format to constrain the model's output. */
const RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    refused: { type: 'boolean' },
    reason: { type: 'string' },
    claims: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          citation: { type: 'string' },
          quote: { type: 'string' },
        },
        required: ['text', 'citation', 'quote'],
      },
    },
  },
  required: ['refused'],
} as const

const SYSTEM = [
  'You answer questions about California insurance claims-handling law using ONLY the numbered passages provided.',
  'For each assertion, emit a claim object: a standalone sentence (text), the exact citation string of the passage it comes from (citation), and a verbatim quote copied from that passage (quote).',
  'Quote text must be copied exactly from a passage — never paraphrase the quote.',
  'If the passages do not answer the question, set refused=true with a brief reason and return no claims.',
  'Return ONLY a JSON object matching the schema. No prose outside the JSON.',
].join(' ')

/** D5-tunable wording; kept deliberately strict for the cheap path. */
export function buildMessages(
  ctx: GenerationContext,
): { role: 'system' | 'user'; content: string }[] {
  const passages = ctx.passages
    .map(
      (p, i) =>
        `[${i + 1}] citation: ${p.citation}\n${p.heading ? `heading: ${p.heading}\n` : ''}text: ${p.text}`,
    )
    .join('\n\n')
  return [
    { role: 'system', content: SYSTEM },
    {
      role: 'user',
      content: `Question: ${ctx.query}\n\nPassages:\n${passages}`,
    },
  ]
}

/** Tolerates wrapped (result.response) and bare (response) shapes, and a response
 *  that is either a structured object or a JSON string. Throws on missing/invalid. */
export function parseGeneration(json: WorkersAiGenResponse): RawGeneration {
  const raw = json.result?.response ?? json.response
  if (raw === undefined || raw === null) {
    throw new Error('Workers AI generation response had no content')
  }
  const obj = typeof raw === 'string' ? JSON.parse(raw) : raw
  const parsed = RawSchema.parse(obj)
  if (parsed.refused)
    return { refused: true, reason: parsed.reason ?? 'unspecified' }
  return { refused: false, claims: parsed.claims }
}

const REPAIR_NOTE =
  'Your previous response was not valid JSON matching the schema. Return ONLY a single valid JSON object now.'

export class WorkersAiGenerator implements Generator {
  readonly id: string
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiGenConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/meta/llama-3.1-8b-instruct'
    this.id = this.model
  }

  async generate(ctx: GenerationContext): Promise<RawGeneration> {
    const base = buildMessages(ctx)
    let lastErr: unknown
    for (let attempt = 0; attempt < 2; attempt++) {
      const messages =
        attempt === 0
          ? base
          : [...base, { role: 'user' as const, content: REPAIR_NOTE }]
      const json = await this.call(messages)
      try {
        return parseGeneration(json)
      } catch (err) {
        lastErr = err
      }
    }
    throw new Error(
      `Workers AI generation returned unparseable output: ${String(lastErr)}`,
    )
  }

  private async call(
    messages: { role: string; content: string }[],
  ): Promise<WorkersAiGenResponse> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messages,
        response_format: {
          type: 'json_schema',
          json_schema: RESPONSE_JSON_SCHEMA,
        },
        max_tokens: 1024,
        temperature: 0.1,
      }),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI generation failed: ${res.status} ${await res.text()}`,
      )
    }
    return (await res.json()) as WorkersAiGenResponse
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/generate/workers-ai.test.ts`
Expected: PASS (9 tests).

- [ ] **Step 5: Commit**

```bash
pnpm run format
git add src/retrieval/generate/workers-ai.ts src/retrieval/generate/workers-ai.test.ts
git commit -m "$(printf 'feat(generate): WorkersAiGenerator REST adapter + parse/repair\n\nCheap-path generation via env Workers AI text model (json_schema\nresponse_format). Tolerant parse (wrapped/bare, object/JSON-string),\nZod validation, one repair retry; non-OK and persistent-unparseable\nthrow (operational failures, never refusals).\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 6: Wire provider + barrel + CLI + script

**Files:**

- Modify: `src/retrieval/providers.ts`
- Modify: `src/retrieval/index.ts`
- Create: `src/retrieval/answer-query.ts`
- Test: `src/retrieval/answer-query.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Add `selectGenerator()` to providers.ts**

Append to `src/retrieval/providers.ts` (and add the imports at the top with the others):

```ts
// add to the import block at the top:
import { FakeGenerator } from './generate/fake'
import { WorkersAiGenerator } from './generate/workers-ai'
import type { Generator } from './generate/types'

// add at the end of the file:
/** Fake when GENERATOR=fake; otherwise Workers AI from CLOUDFLARE_* env. */
export function selectGenerator(): Generator {
  if (process.env.GENERATOR === 'fake') return new FakeGenerator()
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID
  const apiToken = process.env.CLOUDFLARE_API_TOKEN
  if (!accountId || !apiToken) {
    throw new Error(
      'Set CLOUDFLARE_ACCOUNT_ID + CLOUDFLARE_API_TOKEN for real generation, or GENERATOR=fake.',
    )
  }
  return new WorkersAiGenerator({ accountId, apiToken })
}
```

- [ ] **Step 2: Extend the `#/retrieval` barrel**

Append to `src/retrieval/index.ts`:

```ts
export type {
  CitedPassage,
  GenerationContext,
  RawClaim,
  RawGeneration,
  Generator,
  GroundedClaim,
  GroundedAnswer,
  RefusalReason,
  GenerateParams,
} from './generate/types'
export { DEFAULT_GENERATE_PARAMS } from './generate/types'
export { FakeGenerator } from './generate/fake'
export {
  WorkersAiGenerator,
  parseGeneration,
  buildMessages,
} from './generate/workers-ai'
export { verifyClaims } from './generate/verify'
export { generateAnswer } from './generate/generate'
export type { GenerateDeps } from './generate/generate'
```

- [ ] **Step 3: Write the failing test for the CLI formatter**

```ts
// src/retrieval/answer-query.test.ts
import { describe, expect, it } from 'vitest'
import type { GroundedAnswer } from './generate/types'
import { formatAnswer } from './answer-query'

describe('formatAnswer', () => {
  it('renders a refusal with its reason and detail', () => {
    expect(
      formatAnswer({
        kind: 'refused',
        reason: 'model_refused',
        detail: 'no support',
      }),
    ).toBe('REFUSED [model_refused]: no support')
  })
  it('renders a refusal with no detail', () => {
    expect(formatAnswer({ kind: 'refused', reason: 'no_retrieval' })).toBe(
      'REFUSED [no_retrieval]',
    )
  })
  it('renders an answer followed by numbered citations + quotes', () => {
    const ans: GroundedAnswer = {
      kind: 'answered',
      answer: 'Respond within 15 days.',
      claims: [
        {
          text: 'Respond within 15 days.',
          citation: '10 CCR § 2695.5(e)(1)',
          quote: 'within fifteen calendar days',
          chunkId: 'c1',
        },
      ],
    }
    expect(formatAnswer(ans)).toBe(
      'Respond within 15 days.\n\nCitations:\n  [1] 10 CCR § 2695.5(e)(1) — "within fifteen calendar days"',
    )
  })
})
```

- [ ] **Step 4: Run test to verify it fails**

Run: `pnpm exec vitest run src/retrieval/answer-query.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 5: Write answer-query.ts (formatter + CLI entry)**

```ts
// src/retrieval/answer-query.ts
import { pathToFileURL } from 'node:url'
import { createPool } from './store/client'
import { selectEmbedder, selectGenerator, selectReranker } from './providers'
import { retrieve } from './retrieve/retrieve'
import { generateAnswer } from './generate/generate'
import type { GroundedAnswer } from './generate/types'

/** Human-legible rendering of a grounded answer or refusal. */
export function formatAnswer(result: GroundedAnswer): string {
  if (result.kind === 'refused') {
    return `REFUSED [${result.reason}]${result.detail ? `: ${result.detail}` : ''}`
  }
  const cites = result.claims
    .map((c, i) => `  [${i + 1}] ${c.citation} — "${c.quote}"`)
    .join('\n')
  return `${result.answer}\n\nCitations:\n${cites}`
}

// CLI entry: `pnpm run answer:query "<question>"`
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const query = process.argv.slice(2).join(' ').trim()
  if (!query) {
    console.error('usage: pnpm run answer:query "<question>"')
    process.exit(1)
  }
  const pool = createPool()
  try {
    const hits = await retrieve(
      pool,
      { embedder: selectEmbedder(), reranker: selectReranker() },
      query,
    )
    const answer = await generateAnswer(query, hits, {
      generator: selectGenerator(),
    })
    console.log(formatAnswer(answer))
  } finally {
    await pool.end()
  }
}
```

- [ ] **Step 6: Run test to verify it passes**

Run: `pnpm exec vitest run src/retrieval/answer-query.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 7: Add the package.json script**

In `package.json` `scripts`, add after the `retrieve:query` line:

```json
    "answer:query": "tsx src/retrieval/answer-query.ts"
```

- [ ] **Step 8: Verify the whole domain typechecks, lints, and the barrel resolves**

Run: `pnpm run typecheck && pnpm run lint`
Expected: PASS (no errors; no D8 boundary violations).

- [ ] **Step 9: Commit**

```bash
pnpm run format
git add src/retrieval/providers.ts src/retrieval/index.ts src/retrieval/answer-query.ts src/retrieval/answer-query.test.ts package.json
git commit -m "$(printf 'feat(generate): selectGenerator, barrel exports, answer:query CLI\n\nGENERATOR=fake|WorkersAI provider factory, #/retrieval public surface,\nand the answer:query CLI (retrieve -> generateAnswer -> formatAnswer).\nOffline via EMBEDDER=fake RERANKER=fake GENERATOR=fake.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 7: Slim end-to-end (Testcontainers + all fakes)

**Files:**

- Create: `src/retrieval/generate/generate.e2e.test.ts`

Proves the seam end to end offline: seed pgvector, `retrieve()`, `generateAnswer()` returns an `answered` result whose every quote is verbatim-present in its chunk body. Requires Docker (Colima locally; CI has Docker) — same as the existing `retrieve.test.ts`.

- [ ] **Step 1: Write the test**

```ts
// src/retrieval/generate/generate.e2e.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Chunk } from '#/shared'
import type { TestDb } from '../store/testdb'
import { startTestDb } from '../store/testdb'
import { upsertChunks } from '../store/chunk-store'
import { FakeEmbedder } from '../embedder/fake'
import { FakeReranker } from '../reranker/fake'
import { retrieve } from '../retrieve/retrieve'
import { FakeGenerator } from './fake'
import { generateAnswer } from './generate'

function chunkFixture(sub: string, body: string): Chunk {
  return {
    id: `inscode-790.03-${sub}`,
    anchor: {
      path: {
        jurisdiction: 'CA',
        instrument: 'Ins. Code',
        section: '790.03',
        subsectionPath: [sub],
      },
      citation: `Cal. Ins. Code § 790.03(${sub})`,
    },
    contextPrefix: `Cal. Ins. Code § 790.03; subsection (${sub}):`,
    segments: [
      {
        citation: `Cal. Ins. Code § 790.03(${sub})`,
        role: 'anchor',
        text: body,
      },
    ],
    text: body,
    embeddingInput: `Cal. Ins. Code § 790.03; subsection (${sub}):\n${body}`,
    charCount: body.length,
    source: {
      url: 'https://example.test/790.03',
      retrievedDate: '2026-06-06',
      instrument: 'Ins. Code',
      sectionLabel: '§ 790.03',
      sourceDocVersion: '1',
    },
  }
}

describe('generate (e2e: index -> retrieve -> generateAnswer)', () => {
  let db: TestDb
  const embedder = new FakeEmbedder()
  const chunks = [
    chunkFixture(
      'a',
      'The insurer shall acknowledge receipt of the communication.',
    ),
    chunkFixture('b', 'The insurer shall accept or deny the claim in writing.'),
    chunkFixture(
      'c',
      'The insurer shall effectuate prompt fair and equitable settlement of the claim.',
    ),
  ]

  beforeAll(async () => {
    db = await startTestDb()
    const vectors = await embedder.embed(
      chunks.map((c) => c.embeddingInput),
      'document',
    )
    await upsertChunks(db.pool, chunks, {
      embedder: embedder.id,
      dim: embedder.dim,
      vectors,
    })
  }, 120_000)
  afterAll(async () => {
    await db?.stop()
  })

  it('produces an answered result whose quotes are verbatim-present in the cited chunk', async () => {
    const query = 'claim'
    const hits = await retrieve(
      db.pool,
      { embedder, reranker: new FakeReranker() },
      query,
    )
    expect(hits.length).toBeGreaterThan(0)

    const out = await generateAnswer(query, hits, {
      generator: new FakeGenerator(),
    })
    expect(out.kind).toBe('answered')
    if (out.kind !== 'answered') return
    expect(out.claims.length).toBeGreaterThan(0)
    for (const claim of out.claims) {
      const src = hits.find((h) => h.chunk.chunkId === claim.chunkId)
      expect(src, 'claim chunkId resolves to a retrieved hit').toBeDefined()
      // M3's citation-span check, in miniature: the quote is verbatim in the body.
      expect(src!.chunk.body).toContain(claim.quote)
    }
  })

  it('refuses no_retrieval when nothing matches either arm', async () => {
    const hits = await retrieve(
      db.pool,
      { embedder, reranker: new FakeReranker() },
      'zzzznonexistentterm',
      {
        denseK: 0,
        sparseK: 5,
      },
    )
    const out = await generateAnswer('zzzznonexistentterm', hits, {
      generator: new FakeGenerator(),
    })
    expect(out).toEqual({ kind: 'refused', reason: 'no_retrieval' })
  })
})
```

- [ ] **Step 2: Run the test (Docker required)**

Run: `pnpm exec vitest run src/retrieval/generate/generate.e2e.test.ts`
Expected: PASS (2 tests). If Docker isn't running, start Colima first (`colima start`).

- [ ] **Step 3: Commit**

```bash
pnpm run format
git add src/retrieval/generate/generate.e2e.test.ts
git commit -m "$(printf 'test(generate): slim e2e index->retrieve->generateAnswer (fakes)\n\nProves the seam offline on Testcontainers pgvector: every claim quote is\nverbatim-present in its cited chunk body; no_retrieval on an empty match.\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 8: Docs — roadmap checkbox + commands

**Files:**

- Modify: `README.md`
- Modify: `CLAUDE.md`

- [ ] **Step 1: Check off the roadmap slice**

In `README.md`, in the M1 list, change:

```md
- [ ] Generate with section-level citations + refuse-if-unsupported guard
```

to:

```md
- [x] Generate with section-level citations + refuse-if-unsupported guard
```

- [ ] **Step 2: Document the `answer:query` command in README local development**

In `README.md`, under the retrieval commands area near the `pnpm dev` / index section, add a line describing the new entry point (place it after the `index:corpus` description):

```md
`pnpm run answer:query "<question>"` runs the cheap-path retrieve → generate: it retrieves, generates a grounded answer with section-level citations, and applies the refuse-if-unsupported guard — printing the cited answer or `REFUSED [reason]`. `EMBEDDER=fake RERANKER=fake GENERATOR=fake` runs fully offline (deterministic, no creds); set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI generator.
```

- [ ] **Step 3: Update CLAUDE.md commands**

In `CLAUDE.md`, in the Commands section, extend the `retrieve:query` bullet to mention `answer:query` (append after the `retrieve:query` description sentence):

```md
`pnpm run answer:query "<question>"` runs the cheap-path retrieve → generate-with-citations → refuse-guard over the indexed store and prints the cited answer or a refusal; `EMBEDDER=fake RERANKER=fake GENERATOR=fake` runs fully offline, or set `CLOUDFLARE_ACCOUNT_ID` + `CLOUDFLARE_API_TOKEN` for the real Workers AI generator (`@cf/meta/llama-3.1-8b-instruct` by default).
```

Also update the status note near the top of `CLAUDE.md` so the retrieval-core line reflects that generate + refuse guard landed (adjust the existing "the retrieval core (… → cite → refuse guard → agentic loop) is next" sentence to mark generation/refuse done and the agentic loop as next).

- [ ] **Step 4: Commit**

```bash
git add README.md CLAUDE.md
git commit -m "$(printf 'docs: mark generation+refuse-guard slice done; document answer:query\n\nCo-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>')"
```

---

### Task 9: Full gate + finish

- [ ] **Step 1: Run the canonical gate**

Run: `pnpm check`
Expected: PASS — typecheck, lint, `oxfmt --check`, and the full Vitest suite (including the new generate unit tests + e2e) all green. Fix anything red before proceeding.

- [ ] **Step 2: Push the branch**

```bash
git push -u origin m1-generate-citations-refuse-guard
```

> First push on a brand-new branch — the Lefthook pre-push hook skips it (no remote ref to compute the range), so CI is the gate. Confirm CI's `checks` job is green.

- [ ] **Step 3: Open a PR (optional — confirm with the user first)**

```bash
gh pr create --title "M1: generation with section-level citations + refuse-if-unsupported guard" --body "$(cat <<'EOF'
Implements the M1 cheap-path generation slice: consume retrieve()'s FusedHit[] and produce a grounded, per-claim-cited answer or a refusal.

- Per-claim + verbatim-quote contract; citation derived from provenance.
- Three-layer refuse guard: pre-gate (no_retrieval / below_relevance_floor) → model refusal → deterministic verify with drop-and-keep.
- Operational failures throw (never refuse) so the M3 refusal eval set stays clean.
- WorkersAiGenerator (cheap path, json_schema) + FakeGenerator for offline CI.
- answer:query CLI; offline via EMBEDDER=fake RERANKER=fake GENERATOR=fake.

Spec: docs/superpowers/specs/2026-06-09-generation-citations-refuse-guard-design.md

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```

---

## Self-review (performed against the spec)

**Spec coverage:**

- Per-claim + quote contract → Task 1 types, Task 2 verify, Task 5 model schema. ✓
- Three-layer guard (pre-gate / model-instructed / post-verify) → Task 4 orchestrator. ✓
- Drop-and-keep + refuse floor; answer = kept claims → Task 4 (`drop-and-keep`, `no_verified_claims`, compose). ✓
- Quote-as-source-of-truth, citation from provenance, snapping, tie-break, min-length → Task 2. ✓
- Generator seam (fake / Workers AI), provider factory → Tasks 3, 5, 6. ✓
- Workers AI REST + json_schema + Zod + one repair retry; operational failures throw → Task 5. ✓
- CLI + offline path → Task 6; e2e seam → Task 7. ✓
- RefusalReason discriminated enum for M3 scoring → Task 1, exercised in Task 4. ✓
- Docs/roadmap → Task 8; full gate → Task 9. ✓

**Placeholder scan:** No "TBD/handle errors/etc." — every code step is a single complete implementation. The `relevanceFloor: 0` default is a documented, deliberate placeholder _value_ (mechanism present, dormant until D5 calibration), not a missing implementation.

**Type consistency:** `generateAnswer(query, hits, deps, params)` is used consistently in Tasks 4, 6, 7. `CitedPassage` (with `rerankScore`) feeds both `verifyClaims` and `GenerationContext`. `RawGeneration` discriminates on `refused`; `GroundedAnswer` on `kind`. Default model id `@cf/meta/llama-3.1-8b-instruct` matches between Task 5 code, its test assertion, and the Task 8 docs. Barrel exports (Task 6) reference only symbols defined in Tasks 1–5.

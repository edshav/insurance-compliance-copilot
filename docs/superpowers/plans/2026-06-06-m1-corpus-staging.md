# M1 Corpus Slice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Acquire California Ins. Code §790.03 + 10 CCR §2695.1–.14 as public-domain source text and stage it as a per-section, citation-tagged JSON "citation tree", validated by an automated coverage + schema + round-trip + citation harness.

**Architecture:** A deterministic, line-oriented parser turns a canonical cleaned text snapshot of each section into a recursive `CorpusNode` tree where every node carries its full citation path, verbatim text, and provenance. A serializer is the parser's inverse; the validator proves `serialize(parse(raw)) === raw` so no legal text is silently dropped or mutated. Corpus data lives in a top-level `corpus/` directory (out of the Worker bundle); the schema + parser + validator land the first two D8 domain folders (`src/shared`, `src/ingest`) with an import-boundary lint rule.

**Tech Stack:** TypeScript (ESM, `verbatimModuleSyntax`), Zod 4 (schema), Vitest 4 (tests + the `validate:corpus` runner), tsx (the `parse:corpus` CLI), pnpm (exact-pinned deps), ESLint flat config (`no-restricted-imports` boundary rule).

---

## File structure

Created in this slice:

| Path                                 | Responsibility                                                                                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/corpus-schema.ts`        | Zod schemas + inferred types: `CitationPath`, `CorpusNode`, `CorpusDocument`, `CorpusManifest`, `Instrument`, `SectionMeta`                                                                                                                 |
| `src/shared/citation.ts`             | `formatCitation(path)` and `parseCitation(str)` — round-trippable citation rendering                                                                                                                                                        |
| `src/shared/index.ts`                | Public surface for the `shared` domain (re-exports schema + citation)                                                                                                                                                                       |
| `src/ingest/markers.ts`              | `classifyMarker(line)` — the subsection-marker grammar; throws on unrecognized markers                                                                                                                                                      |
| `src/ingest/parse-section.ts`        | `parseSection(rawText, meta)` → `CorpusDocument` (the deterministic parser)                                                                                                                                                                 |
| `src/ingest/serialize.ts`            | `serializeDocument(doc)` → string (inverse of `parseSection`)                                                                                                                                                                               |
| `src/ingest/normalize.ts`            | `normalizeForCompare(text)` — the one documented, symmetric normalization                                                                                                                                                                   |
| `src/ingest/validate-corpus.ts`      | `validateCorpus(dir)` → `{ ok, errors }` (coverage + schema + round-trip + citation)                                                                                                                                                        |
| `src/ingest/parse-corpus.ts`         | CLI (run via tsx): read manifest + raw → write structured JSON                                                                                                                                                                              |
| `src/ingest/index.ts`                | Public surface for the `ingest` domain                                                                                                                                                                                                      |
| `corpus/ca/raw/*.txt`                | Cleaned canonical source snapshots (committed provenance anchor)                                                                                                                                                                            |
| `corpus/ca/raw/SOURCES.md`           | Human-readable provenance (URLs, retrieval dates, licensing note)                                                                                                                                                                           |
| `corpus/ca/structured/*.json`        | Parser output, one per section (committed artifact)                                                                                                                                                                                         |
| `corpus/ca/structured/manifest.json` | Corpus manifest: `asOf`, `version`, per-section provenance                                                                                                                                                                                  |
| `vitest.config.ts`                   | Vitest config (node environment, `#` alias)                                                                                                                                                                                                 |
| Tests                                | `src/shared/citation.test.ts`, `src/ingest/markers.test.ts`, `src/ingest/parse-section.test.ts`, `src/ingest/serialize.test.ts`, `src/ingest/normalize.test.ts`, `src/ingest/validate-corpus.test.ts`, `src/ingest/corpus.validate.test.ts` |

Modified:

| Path               | Change                                                                                                                     |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `package.json`     | add `zod` (dep) + `tsx` (devDep), exact-pinned; add `imports` subpath keys; add `parse:corpus` + `validate:corpus` scripts |
| `eslint.config.js` | add the import-boundary `no-restricted-imports` rule                                                                       |

---

## Task 1: Project wiring — deps, subpath imports, scripts, vitest config

**Files:**

- Modify: `package.json`
- Create: `vitest.config.ts`

- [ ] **Step 1: Add the dependencies (exact-pinned)**

Run:

```bash
pnpm add -E zod && pnpm add -DE tsx
```

Expected: `package.json` gains `"zod": "<version>"` in `dependencies` and `"tsx": "<version>"` in `devDependencies`, both **without** a `^` prefix (the `-E` flag pins exact, per D9). Confirm zod resolved to **4.x** — Task 3's recursive schema uses the Zod 4 getter pattern (`get children()`), which does not exist in Zod 3.

- [ ] **Step 2: Add explicit public-surface subpath keys + scripts to `package.json`**

Replace the `"imports"` block so the domain index files resolve identically under tsx, Vite, and tsc (exact keys win over the wildcard):

```json
  "imports": {
    "#/shared": "./src/shared/index.ts",
    "#/ingest": "./src/ingest/index.ts",
    "#/*": "./src/*"
  },
```

Add these two entries to `"scripts"` (keep the existing ones):

```json
    "parse:corpus": "tsx src/ingest/parse-corpus.ts",
    "validate:corpus": "vitest run src/ingest/corpus.validate.test.ts",
```

- [ ] **Step 3: Create `vitest.config.ts`**

```ts
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: { '#': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
})
```

- [ ] **Step 4: Verify install + typecheck still green**

Run: `pnpm install && pnpm run typecheck`
Expected: install succeeds; `tsc --noEmit` exits 0 (no type errors).

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-lock.yaml vitest.config.ts
git commit -m "build: add zod + tsx, corpus scripts, and vitest node config for M1 ingest"
```

---

## Task 2: Land the `shared` + `ingest` domain folders with the import-boundary rule

**Files:**

- Create: `src/shared/index.ts` (temporary stub, filled in Task 5)
- Create: `src/ingest/index.ts` (temporary stub, filled in Task 10)
- Modify: `eslint.config.js`

- [ ] **Step 1: Create placeholder public surfaces**

`src/shared/index.ts`:

```ts
export {}
```

`src/ingest/index.ts`:

```ts
export {}
```

- [ ] **Step 2: Add the import-boundary rule to `eslint.config.js`**

Insert a new config object into the exported array, after the existing rules block:

```js
  {
    files: ['src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              // NOTE: use `regex`, not `group`. ESLint's `group` matcher is
              // gitignore-style, where `#` is a comment char, so `#/shared/*`
              // patterns are silently dropped and never match. `regex` works.
              regex: '^#/(shared|ingest|retrieval|agent|evals|observability)/.+',
              message:
                'Import a domain through its public surface (e.g. "#/shared"), not its internals. See DECISIONS D8.',
            },
          ],
        },
      ],
    },
  },
```

- [ ] **Step 3: Verify lint is green and the rule actually fires**

Run: `pnpm run lint`
Expected: exits 0 (existing `#/lib/*`, `#/components/*` imports are not restricted; the new folders have no internal cross-imports yet).

Then temporarily prove the rule works — create `src/ingest/_boundary_probe.ts` (imports the existing `#/shared/index` stub via its deep path, so the file resolves and only the boundary rule fires):

```ts
import * as probe from '#/shared/index'
console.log(probe)
```

Run: `pnpm run lint`
Expected: FAIL with the "Import a domain through its public surface" message on that line.
Then delete the probe: `rm src/ingest/_boundary_probe.ts` and re-run `pnpm run lint` → exits 0.

- [ ] **Step 4: Commit**

```bash
git add src/shared/index.ts src/ingest/index.ts eslint.config.js
git commit -m "chore: scaffold shared + ingest domain folders with import-boundary rule (D8)"
```

---

## Task 3: Citation-tree Zod schema + types

**Files:**

- Create: `src/shared/corpus-schema.ts`
- Test: `src/shared/corpus-schema.test.ts`

- [ ] **Step 1: Write the failing test**

`src/shared/corpus-schema.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { corpusNodeSchema, corpusDocumentSchema } from './corpus-schema'

const leaf = {
  label: '(1)',
  path: {
    jurisdiction: 'CA',
    instrument: '10 CCR',
    section: '2695.7',
    subsectionPath: ['b', '1'],
  },
  citation: '10 CCR § 2695.7(b)(1)',
  text: 'A leaf.',
  children: [],
}

describe('corpusNodeSchema', () => {
  it('accepts a well-formed recursive node', () => {
    const node = {
      ...leaf,
      label: '(b)',
      path: { ...leaf.path, subsectionPath: ['b'] },
      citation: '10 CCR § 2695.7(b)',
      text: '',
      children: [leaf],
    }
    expect(corpusNodeSchema.safeParse(node).success).toBe(true)
  })

  it('rejects a node missing required text', () => {
    const bad = { ...leaf, text: undefined }
    expect(corpusNodeSchema.safeParse(bad).success).toBe(false)
  })
})

describe('corpusDocumentSchema', () => {
  it('accepts a document with source provenance and a root', () => {
    const doc = {
      source: {
        url: 'https://example.gov/2695.7',
        retrievedDate: '2026-06-06',
        instrument: '10 CCR',
        sectionLabel: '§ 2695.7',
        sourceDocVersion: '1',
      },
      root: {
        ...leaf,
        label: '§ 2695.7',
        path: { ...leaf.path, subsectionPath: [] },
        citation: '10 CCR § 2695.7',
        text: '',
        children: [],
      },
    }
    expect(corpusDocumentSchema.safeParse(doc).success).toBe(true)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/shared/corpus-schema.test.ts`
Expected: FAIL — cannot resolve `./corpus-schema`.

- [ ] **Step 3: Write the schema**

`src/shared/corpus-schema.ts`:

```ts
import { z } from 'zod'

export const instrumentSchema = z.enum(['Ins. Code', '10 CCR'])
export type Instrument = z.infer<typeof instrumentSchema>

export const citationPathSchema = z.object({
  jurisdiction: z.literal('CA'),
  instrument: instrumentSchema,
  section: z.string(),
  subsectionPath: z.array(z.string()),
})
export type CitationPath = z.infer<typeof citationPathSchema>

export const corpusNodeSchema = z.object({
  label: z.string(),
  heading: z.string().optional(),
  path: citationPathSchema,
  citation: z.string(),
  text: z.string(),
  get children() {
    return z.array(corpusNodeSchema)
  },
})
export type CorpusNode = z.infer<typeof corpusNodeSchema>

export const corpusDocumentSchema = z.object({
  source: z.object({
    url: z.url(),
    retrievedDate: z.string(),
    instrument: instrumentSchema,
    sectionLabel: z.string(),
    sourceDocVersion: z.string(),
  }),
  root: corpusNodeSchema,
})
export type CorpusDocument = z.infer<typeof corpusDocumentSchema>

export const corpusManifestSchema = z.object({
  corpus: z.literal('ca'),
  asOf: z.string(),
  version: z.string(),
  sections: z.array(
    z.object({
      file: z.string(),
      instrument: instrumentSchema,
      section: z.string(),
      url: z.url(),
      retrievedDate: z.string(),
      sourceDocVersion: z.string(),
    }),
  ),
})
export type CorpusManifest = z.infer<typeof corpusManifestSchema>

/** Per-section provenance passed to the parser. */
export interface SectionMeta {
  instrument: Instrument
  section: string
  url: string
  retrievedDate: string
  sourceDocVersion: string
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/shared/corpus-schema.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/shared/corpus-schema.ts src/shared/corpus-schema.test.ts
git commit -m "feat(shared): citation-tree Zod schema + types"
```

---

## Task 4: Citation formatting (round-trippable)

**Files:**

- Create: `src/shared/citation.ts`
- Test: `src/shared/citation.test.ts`

- [ ] **Step 1: Write the failing test**

`src/shared/citation.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { formatCitation, parseCitation } from './citation'
import type { CitationPath } from './corpus-schema'

const cases: Array<[CitationPath, string]> = [
  [
    {
      jurisdiction: 'CA',
      instrument: 'Ins. Code',
      section: '790.03',
      subsectionPath: ['h', '1'],
    },
    'Cal. Ins. Code § 790.03(h)(1)',
  ],
  [
    {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.7',
      subsectionPath: ['b', '1'],
    },
    '10 CCR § 2695.7(b)(1)',
  ],
  [
    {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.7',
      subsectionPath: [],
    },
    '10 CCR § 2695.7',
  ],
]

describe('formatCitation', () => {
  it.each(cases)('renders %j as %s', (path, expected) => {
    expect(formatCitation(path)).toBe(expected)
  })
})

describe('parseCitation', () => {
  it.each(cases)('round-trips %s', (path, str) => {
    expect(parseCitation(str)).toEqual(path)
  })

  it('throws on an unparseable citation', () => {
    expect(() => parseCitation('not a citation')).toThrow()
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/shared/citation.test.ts`
Expected: FAIL — cannot resolve `./citation`.

- [ ] **Step 3: Write the implementation**

`src/shared/citation.ts`:

```ts
import type { CitationPath, Instrument } from './corpus-schema'

function prefixFor(instrument: Instrument): string {
  return instrument === 'Ins. Code' ? 'Cal. Ins. Code §' : '10 CCR §'
}

export function formatCitation(path: CitationPath): string {
  const subs = path.subsectionPath.map((s) => `(${s})`).join('')
  return `${prefixFor(path.instrument)} ${path.section}${subs}`
}

export function parseCitation(citation: string): CitationPath {
  const m = citation.match(
    /^(Cal\. Ins\. Code|10 CCR) §\s(\S+?)((?:\([^)]+\))*)$/,
  )
  if (!m) throw new Error(`Unparseable citation: ${JSON.stringify(citation)}`)
  const instrument: Instrument =
    m[1] === 'Cal. Ins. Code' ? 'Ins. Code' : '10 CCR'
  const subsectionPath = m[3]
    ? [...m[3].matchAll(/\(([^)]+)\)/g)].map((x) => x[1])
    : []
  return { jurisdiction: 'CA', instrument, section: m[2], subsectionPath }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/shared/citation.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/shared/citation.ts src/shared/citation.test.ts
git commit -m "feat(shared): round-trippable citation formatter"
```

---

## Task 5: `shared` public surface

**Files:**

- Modify: `src/shared/index.ts`

- [ ] **Step 1: Replace the stub with real re-exports**

`src/shared/index.ts`:

```ts
export {
  citationPathSchema,
  corpusNodeSchema,
  corpusDocumentSchema,
  corpusManifestSchema,
  instrumentSchema,
} from './corpus-schema'
export type {
  CitationPath,
  CorpusNode,
  CorpusDocument,
  CorpusManifest,
  Instrument,
  SectionMeta,
} from './corpus-schema'
export { formatCitation, parseCitation } from './citation'
```

- [ ] **Step 2: Verify the public surface resolves and typechecks**

Create a temporary file `src/ingest/_surface_probe.ts`:

```ts
import { formatCitation } from '#/shared'
import type { CorpusNode } from '#/shared'
const n: CorpusNode | null = null
console.log(formatCitation, n)
```

Run: `pnpm run typecheck && pnpm run lint`
Expected: both exit 0 (importing the bare `#/shared` surface is allowed; deep imports would have failed lint).
Then run via the script runtime to confirm tsx resolution: `pnpm exec tsx src/ingest/_surface_probe.ts`
Expected: prints `[Function: formatCitation] null` with no resolution error.
Then delete it: `rm src/ingest/_surface_probe.ts`.

- [ ] **Step 3: Commit**

```bash
git add src/shared/index.ts
git commit -m "feat(shared): export public surface (schema + citation)"
```

---

## Task 6: Subsection-marker grammar

**Files:**

- Create: `src/ingest/markers.ts`
- Test: `src/ingest/markers.test.ts`

- [ ] **Step 1: Write the failing test**

`src/ingest/markers.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { classifyMarker } from './markers'

describe('classifyMarker', () => {
  it('classifies a lowercase-letter subdivision', () => {
    expect(classifyMarker('(h) text here')).toEqual({
      token: 'h',
      label: '(h)',
      kind: 'alpha-lower',
      rank: 1,
      rest: 'text here',
    })
  })
  it('classifies a numeric paragraph', () => {
    expect(classifyMarker('(12) text')).toEqual({
      token: '12',
      label: '(12)',
      kind: 'numeric',
      rank: 2,
      rest: 'text',
    })
  })
  it('classifies an uppercase subparagraph', () => {
    expect(classifyMarker('(A) text')).toEqual({
      token: 'A',
      label: '(A)',
      kind: 'alpha-upper',
      rank: 3,
      rest: 'text',
    })
  })
  it('returns null for a plain text line', () => {
    expect(classifyMarker('This is body text.')).toBeNull()
  })
  it('throws loudly on an unrecognized marker-like token', () => {
    expect(() => classifyMarker('(ii) roman clause')).toThrow(
      /Unrecognized subsection marker/,
    )
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/ingest/markers.test.ts`
Expected: FAIL — cannot resolve `./markers`.

- [ ] **Step 3: Write the implementation**

`src/ingest/markers.ts`:

```ts
export type MarkerKind = 'alpha-lower' | 'numeric' | 'alpha-upper'

export interface Marker {
  token: string
  label: string
  kind: MarkerKind
  rank: number
  rest: string
}

const RANK: Record<MarkerKind, number> = {
  'alpha-lower': 1,
  numeric: 2,
  'alpha-upper': 3,
}

const MARKER_RE = /^\((\d+|[A-Za-z])\)(?: (.*))?$/

/**
 * Classify a line's leading subsection marker.
 * Returns null for plain body text. Throws on a marker-like token we don't
 * support (e.g. a roman-numeral clause) so corpus drift fails loudly rather
 * than silently dropping text.
 */
export function classifyMarker(line: string): Marker | null {
  const m = line.match(MARKER_RE)
  if (!m) {
    if (/^\([^)]*\)/.test(line)) {
      throw new Error(`Unrecognized subsection marker: ${JSON.stringify(line)}`)
    }
    return null
  }
  const token = m[1]
  // `|| ''` not `?? ''`: RegExp match groups type as `string`, so `??` trips
  // @typescript-eslint/no-unnecessary-condition. `|| ''` is lint-clean and
  // behaviorally identical (handles the runtime undefined for an absent group).
  const rest = m[2] || ''
  const kind: MarkerKind = /^\d+$/.test(token)
    ? 'numeric'
    : /^[a-z]$/.test(token)
      ? 'alpha-lower'
      : 'alpha-upper'
  return { token, label: `(${token})`, kind, rank: RANK[kind], rest }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/ingest/markers.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ingest/markers.ts src/ingest/markers.test.ts
git commit -m "feat(ingest): subsection-marker grammar with loud failure"
```

---

## Task 7: The deterministic section parser

**Files:**

- Create: `src/ingest/parse-section.ts`
- Test: `src/ingest/parse-section.test.ts`

The canonical cleaned text format the parser consumes:

- Line 1: `§ <section>.` optionally followed by `<heading>` (the section caption).
- Lead-in (chapeau) text lines follow until the first marker line.
- Each subsection marker (`(a) …`, `(1) …`, `(A) …`) starts its own line; nesting is by marker rank.
- Continuation lines (no leading marker) append to the most recently opened node.

- [ ] **Step 1: Write the failing test**

`src/ingest/parse-section.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { parseSection } from './parse-section'
import type { SectionMeta } from '#/shared'

const meta: SectionMeta = {
  instrument: '10 CCR',
  section: '9999.1',
  url: 'https://example.gov/9999.1',
  retrievedDate: '2026-06-06',
  sourceDocVersion: '1',
}

const raw = [
  '§ 9999.1. Test Heading',
  'Lead-in text.',
  '(a) First subsection.',
  '(1) A paragraph.',
  '(A) A subparagraph.',
  '(b) Second subsection.',
].join('\n')

describe('parseSection', () => {
  it('builds a nested tree with citation paths', () => {
    const doc = parseSection(raw, meta)
    expect(doc.source).toEqual({
      url: meta.url,
      retrievedDate: meta.retrievedDate,
      instrument: '10 CCR',
      sectionLabel: '§ 9999.1',
      sourceDocVersion: '1',
    })
    expect(doc.root.label).toBe('§ 9999.1')
    expect(doc.root.heading).toBe('Test Heading')
    expect(doc.root.text).toBe('Lead-in text.')
    expect(doc.root.children.map((c) => c.label)).toEqual(['(a)', '(b)'])

    const a = doc.root.children[0]
    expect(a.citation).toBe('10 CCR § 9999.1(a)')
    expect(a.text).toBe('First subsection.')
    const a1 = a.children[0]
    expect(a1.citation).toBe('10 CCR § 9999.1(a)(1)')
    const a1A = a1.children[0]
    expect(a1A.citation).toBe('10 CCR § 9999.1(a)(1)(A)')
    expect(a1A.text).toBe('A subparagraph.')
  })

  it('treats a section with no heading correctly', () => {
    const doc = parseSection('§ 9999.2.\n(a) Only.', {
      ...meta,
      section: '9999.2',
    })
    expect(doc.root.heading).toBeUndefined()
    expect(doc.root.text).toBe('')
    expect(doc.root.children[0].text).toBe('Only.')
  })

  it('appends continuation lines to the current node', () => {
    const doc = parseSection('§ 9999.3.\n(a) Line one.\ncontinued.', {
      ...meta,
      section: '9999.3',
    })
    expect(doc.root.children[0].text).toBe('Line one.\ncontinued.')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/ingest/parse-section.test.ts`
Expected: FAIL — cannot resolve `./parse-section`.

- [ ] **Step 3: Write the implementation**

`src/ingest/parse-section.ts`:

```ts
import { formatCitation } from '#/shared'
import type { CorpusDocument, CorpusNode, SectionMeta } from '#/shared'
import { classifyMarker } from './markers'

const HEADER_RE = /^§\s(\S+?)\.(?:\s(.*))?$/

interface Frame {
  node: CorpusNode
  rank: number
}

function makeNode(
  meta: SectionMeta,
  label: string,
  subsectionPath: Array<string>,
  text: string,
): CorpusNode {
  const path = {
    jurisdiction: 'CA' as const,
    instrument: meta.instrument,
    section: meta.section,
    subsectionPath,
  }
  return { label, path, citation: formatCitation(path), text, children: [] }
}

export function parseSection(
  rawText: string,
  meta: SectionMeta,
): CorpusDocument {
  const lines = rawText.split('\n')
  const header = lines[0].match(HEADER_RE)
  if (!header)
    throw new Error(
      `Section ${meta.section}: first line is not a "§ <section>." header: ${JSON.stringify(lines[0])}`,
    )

  const root = makeNode(meta, `§ ${header[1]}`, [], '')
  // `(header[2] || '')` not `header[2]?.trim()`: the group types as `string`, so
  // optional-chaining trips @typescript-eslint/no-unnecessary-condition.
  const heading = (header[2] || '').trim()
  if (heading) root.heading = heading

  const stack: Array<Frame> = [{ node: root, rank: 0 }]

  for (const line of lines.slice(1)) {
    const marker = classifyMarker(line)
    if (marker) {
      while (stack.length > 1 && stack[stack.length - 1].rank >= marker.rank)
        stack.pop()
      const parent = stack[stack.length - 1].node
      const node = makeNode(
        meta,
        marker.label,
        [...parent.path.subsectionPath, marker.token],
        marker.rest,
      )
      parent.children.push(node)
      stack.push({ node, rank: marker.rank })
    } else {
      const current = stack[stack.length - 1].node
      current.text = current.text ? `${current.text}\n${line}` : line
    }
  }

  return {
    source: {
      url: meta.url,
      retrievedDate: meta.retrievedDate,
      instrument: meta.instrument,
      sectionLabel: `§ ${meta.section}`,
      sourceDocVersion: meta.sourceDocVersion,
    },
    root,
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/ingest/parse-section.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ingest/parse-section.ts src/ingest/parse-section.test.ts
git commit -m "feat(ingest): deterministic section parser -> citation tree"
```

---

## Task 8: The serializer (parser inverse)

**Files:**

- Create: `src/ingest/serialize.ts`
- Test: `src/ingest/serialize.test.ts`

- [ ] **Step 1: Write the failing test**

`src/ingest/serialize.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { parseSection } from './parse-section'
import { serializeDocument } from './serialize'
import type { SectionMeta } from '#/shared'

const meta: SectionMeta = {
  instrument: '10 CCR',
  section: '9999.1',
  url: 'https://example.gov/9999.1',
  retrievedDate: '2026-06-06',
  sourceDocVersion: '1',
}

describe('serializeDocument', () => {
  it('is the inverse of parseSection (round-trips)', () => {
    const raw = [
      '§ 9999.1. Test Heading',
      'Lead-in text.',
      '(a) First subsection.',
      '(1) A paragraph.',
      '(A) A subparagraph.',
      '(b) Second subsection.',
      'continued.',
    ].join('\n')
    expect(serializeDocument(parseSection(raw, meta))).toBe(raw)
  })

  it('round-trips a section with no heading and no lead-in', () => {
    const raw = ['§ 9999.2.', '(a) Only.'].join('\n')
    expect(
      serializeDocument(parseSection(raw, { ...meta, section: '9999.2' })),
    ).toBe(raw)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/ingest/serialize.test.ts`
Expected: FAIL — cannot resolve `./serialize`.

- [ ] **Step 3: Write the implementation**

`src/ingest/serialize.ts`:

```ts
import type { CorpusDocument, CorpusNode } from '#/shared'

function emit(node: CorpusNode, isRoot: boolean, out: Array<string>): void {
  if (isRoot) {
    out.push(node.heading ? `${node.label}. ${node.heading}` : `${node.label}.`)
    if (node.text) out.push(node.text)
  } else {
    const textLines = node.text === '' ? [] : node.text.split('\n')
    const first =
      textLines.length > 0 ? `${node.label} ${textLines[0]}` : node.label
    out.push(first)
    for (const line of textLines.slice(1)) out.push(line)
  }
  for (const child of node.children) emit(child, false, out)
}

export function serializeDocument(doc: CorpusDocument): string {
  const out: Array<string> = []
  emit(doc.root, true, out)
  return out.join('\n')
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/ingest/serialize.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ingest/serialize.ts src/ingest/serialize.test.ts
git commit -m "feat(ingest): document serializer (inverse of parser)"
```

---

## Task 9: The comparison normalization

**Files:**

- Create: `src/ingest/normalize.ts`
- Test: `src/ingest/normalize.test.ts`

- [ ] **Step 1: Write the failing test**

`src/ingest/normalize.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { normalizeForCompare } from './normalize'

describe('normalizeForCompare', () => {
  it('converts CRLF to LF', () => {
    expect(normalizeForCompare('a\r\nb')).toBe('a\nb')
  })
  it('strips trailing whitespace per line', () => {
    expect(normalizeForCompare('a   \nb\t')).toBe('a\nb')
  })
  it('strips trailing blank lines', () => {
    expect(normalizeForCompare('a\nb\n\n\n')).toBe('a\nb')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/ingest/normalize.test.ts`
Expected: FAIL — cannot resolve `./normalize`.

- [ ] **Step 3: Write the implementation**

`src/ingest/normalize.ts`:

```ts
/**
 * The single documented, symmetric normalization applied to BOTH sides of the
 * round-trip fidelity check: normalize line endings, strip trailing whitespace
 * per line, and drop trailing blank lines.
 */
export function normalizeForCompare(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '')
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/ingest/normalize.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ingest/normalize.ts src/ingest/normalize.test.ts
git commit -m "feat(ingest): symmetric normalization for round-trip checks"
```

---

## Task 10: The validation harness + `ingest` public surface

**Files:**

- Create: `src/ingest/validate-corpus.ts`
- Test: `src/ingest/validate-corpus.test.ts`
- Modify: `src/ingest/index.ts`

`validateCorpus(dir)` checks, for the corpus rooted at `dir` (containing `raw/` and `structured/`):

1. **Coverage** — every manifest section has `raw/<file>.txt` + `structured/<file>.json`; no unexpected files.
2. **Schema** — every structured JSON validates against `corpusDocumentSchema`.
3. **Reproducibility + round-trip** — `parseSection(raw, meta)` deep-equals the committed structured doc, and `normalizeForCompare(serializeDocument(doc)) === normalizeForCompare(raw)`.
4. **Citation well-formedness** — every node's `citation === formatCitation(node.path)`, `parseCitation` round-trips it, citations are unique within a document, and `path.section`/`instrument` match the manifest entry.

- [ ] **Step 1: Write the failing test**

`src/ingest/validate-corpus.test.ts`:

```ts
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseSection } from './parse-section'
import { validateCorpus } from './validate-corpus'
import type { SectionMeta } from '#/shared'

const meta: SectionMeta = {
  instrument: '10 CCR',
  section: '9999.1',
  url: 'https://example.gov/9999.1',
  retrievedDate: '2026-06-06',
  sourceDocVersion: '1',
}
const raw = ['§ 9999.1. Test Heading', '(a) First.', '(b) Second.'].join('\n')

function makeCorpus(): string {
  const dir = mkdtempSync(join(tmpdir(), 'corpus-'))
  mkdirSync(join(dir, 'raw'))
  mkdirSync(join(dir, 'structured'))
  writeFileSync(join(dir, 'raw', 'sec.txt'), raw)
  writeFileSync(
    join(dir, 'structured', 'sec.json'),
    JSON.stringify(parseSection(raw, meta), null, 2),
  )
  writeFileSync(
    join(dir, 'structured', 'manifest.json'),
    JSON.stringify(
      {
        corpus: 'ca',
        asOf: '2026-06-06',
        version: '1',
        sections: [{ file: 'sec', ...meta }],
      },
      null,
      2,
    ),
  )
  return dir
}

describe('validateCorpus', () => {
  let dir: string
  beforeEach(() => {
    dir = makeCorpus()
  })

  it('passes for a faithful corpus', () => {
    expect(validateCorpus(dir)).toEqual({ ok: true, errors: [] })
  })

  it('fails when a structured file drifts from its raw source', () => {
    writeFileSync(
      join(dir, 'structured', 'sec.json'),
      JSON.stringify(
        parseSection('§ 9999.1. Test Heading\n(a) TAMPERED.', meta),
        null,
        2,
      ),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/round-trip|reproduce/i)
  })

  it('fails when a manifest section has no structured file', () => {
    writeFileSync(
      join(dir, 'structured', 'manifest.json'),
      JSON.stringify(
        {
          corpus: 'ca',
          asOf: '2026-06-06',
          version: '1',
          sections: [
            { file: 'sec', ...meta },
            { file: 'missing', ...meta },
          ],
        },
        null,
        2,
      ),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/missing/i)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm vitest run src/ingest/validate-corpus.test.ts`
Expected: FAIL — cannot resolve `./validate-corpus`.

- [ ] **Step 3: Write the implementation**

`src/ingest/validate-corpus.ts`:

```ts
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  corpusDocumentSchema,
  corpusManifestSchema,
  formatCitation,
  parseCitation,
} from '#/shared'
import type { CorpusManifest, CorpusNode, SectionMeta } from '#/shared'
import { parseSection } from './parse-section'
import { serializeDocument } from './serialize'
import { normalizeForCompare } from './normalize'

export interface ValidationResult {
  ok: boolean
  errors: Array<string>
}

function walk(node: CorpusNode, visit: (n: CorpusNode) => void): void {
  visit(node)
  for (const child of node.children) walk(child, visit)
}

/** Order-insensitive structural compare (Zod reorders object keys on parse). */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(obj)
        .sort()
        .map((k) => [k, sortKeys(obj[k])]),
    )
  }
  return value
}

function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeys(value))
}

export function validateCorpus(dir: string): ValidationResult {
  const errors: Array<string> = []
  const rawDir = join(dir, 'raw')
  const structuredDir = join(dir, 'structured')

  const manifestRaw = readFileSync(join(structuredDir, 'manifest.json'), 'utf8')
  const manifestParse = corpusManifestSchema.safeParse(JSON.parse(manifestRaw))
  if (!manifestParse.success) {
    return {
      ok: false,
      errors: [`manifest.json failed schema: ${manifestParse.error.message}`],
    }
  }
  const manifest: CorpusManifest = manifestParse.data

  // Coverage: no unexpected files.
  const expectedRaw = new Set([
    'SOURCES.md',
    ...manifest.sections.map((s) => `${s.file}.txt`),
  ])
  for (const f of readdirSync(rawDir)) {
    if (!expectedRaw.has(f)) errors.push(`raw/: unexpected file ${f}`)
  }
  const expectedStructured = new Set([
    'manifest.json',
    ...manifest.sections.map((s) => `${s.file}.json`),
  ])
  for (const f of readdirSync(structuredDir)) {
    if (!expectedStructured.has(f))
      errors.push(`structured/: unexpected file ${f}`)
  }

  for (const entry of manifest.sections) {
    const rawPath = join(rawDir, `${entry.file}.txt`)
    const structuredPath = join(structuredDir, `${entry.file}.json`)
    if (!existsSync(rawPath)) {
      errors.push(`coverage: missing raw/${entry.file}.txt`)
      continue
    }
    if (!existsSync(structuredPath)) {
      errors.push(`coverage: missing structured/${entry.file}.json`)
      continue
    }

    const rawText = readFileSync(rawPath, 'utf8')
    const structuredJson: unknown = JSON.parse(
      readFileSync(structuredPath, 'utf8'),
    )

    const schema = corpusDocumentSchema.safeParse(structuredJson)
    if (!schema.success) {
      errors.push(
        `${entry.file}: structured JSON failed schema: ${schema.error.message}`,
      )
      continue
    }
    const doc = schema.data

    const meta: SectionMeta = {
      instrument: entry.instrument,
      section: entry.section,
      url: entry.url,
      retrievedDate: entry.retrievedDate,
      sourceDocVersion: entry.sourceDocVersion,
    }

    // Reproducibility: structured must equal a fresh parse of raw.
    let reparsed: CorpusDocument
    try {
      reparsed = parseSection(rawText, meta)
    } catch (e) {
      errors.push(`${entry.file}: parser threw: ${(e as Error).message}`)
      continue
    }
    if (stableStringify(reparsed) !== stableStringify(doc)) {
      errors.push(
        `${entry.file}: structured JSON does not reproduce from raw (re-run parse:corpus)`,
      )
    }

    // Round-trip fidelity: serialize(structured) must equal raw.
    if (
      normalizeForCompare(serializeDocument(doc)) !==
      normalizeForCompare(rawText)
    ) {
      errors.push(
        `${entry.file}: round-trip mismatch — serialize(structured) does not reproduce raw`,
      )
    }

    // Citation well-formedness.
    const seen = new Set<string>()
    walk(doc.root, (n) => {
      if (n.citation !== formatCitation(n.path)) {
        errors.push(
          `${entry.file}: citation "${n.citation}" does not match formatCitation(path)`,
        )
      }
      try {
        if (
          stableStringify(parseCitation(n.citation)) !== stableStringify(n.path)
        ) {
          errors.push(
            `${entry.file}: citation "${n.citation}" does not round-trip through parseCitation`,
          )
        }
      } catch {
        errors.push(`${entry.file}: citation "${n.citation}" is unparseable`)
      }
      if (seen.has(n.citation))
        errors.push(`${entry.file}: duplicate citation "${n.citation}"`)
      seen.add(n.citation)
      if (
        n.path.section !== entry.section ||
        n.path.instrument !== entry.instrument
      ) {
        errors.push(
          `${entry.file}: node "${n.citation}" has section/instrument mismatching the manifest`,
        )
      }
    })
  }

  return { ok: errors.length === 0, errors }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm vitest run src/ingest/validate-corpus.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Fill in the `ingest` public surface**

`src/ingest/index.ts`:

```ts
export { parseSection } from './parse-section'
export { serializeDocument } from './serialize'
export { normalizeForCompare } from './normalize'
export { validateCorpus } from './validate-corpus'
export type { ValidationResult } from './validate-corpus'
```

- [ ] **Step 6: Verify typecheck + lint**

Run: `pnpm run typecheck && pnpm run lint`
Expected: both exit 0.

- [ ] **Step 7: Commit**

```bash
git add src/ingest/validate-corpus.ts src/ingest/validate-corpus.test.ts src/ingest/index.ts
git commit -m "feat(ingest): corpus validation harness + public surface"
```

---

## Task 11: The `parse:corpus` CLI

**Files:**

- Create: `src/ingest/parse-corpus.ts`

This script reads `corpus/ca/structured/manifest.json`, parses each `corpus/ca/raw/<file>.txt`, and writes `corpus/ca/structured/<file>.json`. It is the only tsx-run script.

- [ ] **Step 1: Write the CLI**

`src/ingest/parse-corpus.ts`:

```ts
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { corpusManifestSchema } from '#/shared'
import type { SectionMeta } from '#/shared'
import { parseSection } from './parse-section'

const corpusDir = join(process.cwd(), 'corpus', 'ca')
const structuredDir = join(corpusDir, 'structured')
const rawDir = join(corpusDir, 'raw')

const manifest = corpusManifestSchema.parse(
  JSON.parse(readFileSync(join(structuredDir, 'manifest.json'), 'utf8')),
)

for (const entry of manifest.sections) {
  const rawText = readFileSync(join(rawDir, `${entry.file}.txt`), 'utf8')
  const meta: SectionMeta = {
    instrument: entry.instrument,
    section: entry.section,
    url: entry.url,
    retrievedDate: entry.retrievedDate,
    sourceDocVersion: entry.sourceDocVersion,
  }
  const doc = parseSection(rawText, meta)
  writeFileSync(
    join(structuredDir, `${entry.file}.json`),
    `${JSON.stringify(doc, null, 2)}\n`,
  )
  console.log(
    `parsed ${entry.file} -> ${doc.root.children.length} top-level subsections`,
  )
}
```

- [ ] **Step 2: Verify it typechecks and runs (no data yet → expects a clear error)**

Run: `pnpm run typecheck`
Expected: exits 0.
Run: `pnpm run parse:corpus`
Expected: throws `ENOENT` on `corpus/ca/structured/manifest.json` (data arrives in Task 12). This confirms the script wires up and resolves `#/shared` under tsx.

- [ ] **Step 3: Commit**

```bash
git add src/ingest/parse-corpus.ts
git commit -m "feat(ingest): parse:corpus CLI (raw -> structured)"
```

---

## Task 12: Acquire the raw corpus + provenance + manifest

This is a data-curation task (not TDD). It uses the WebFetch tool to retrieve official public-domain text, cleans it to the canonical format from Task 7, and records provenance.

**Files:**

- Create: `corpus/ca/raw/ins-code-790.03.txt`
- Create: `corpus/ca/raw/10-ccr-2695.01.txt` … `10-ccr-2695.14.txt` (one per existing section)
- Create: `corpus/ca/raw/SOURCES.md`
- Create: `corpus/ca/structured/manifest.json`

- [ ] **Step 1: Fetch the statute**

WebFetch `https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=INS&sectionNum=790.03.` (California Legislative Information — official).
Extract the **enacted text only** (no editorial notes/history). Confirm subdivisions (a)–(h) are present and (h) enumerates the claims-settlement practices.

- [ ] **Step 2: Fetch the regulations**

For each of §2695.1 … §2695.14, fetch from the official California Code of Regulations (Title 10) portal. If the official portal does not yield cleanly extractable text, fall back to an established public-law mirror (e.g. Justia) per `docs/corpus.md`, and record exactly which source was used. Take **enacted text only** — never copy a commercial host's editorial annotations or HTML wrapper. Record any section that is **reserved/repealed** and omit it (the manifest lists only sections that exist).

- [ ] **Step 3: Clean each section to the canonical format**

For every section, produce a `.txt` whose shape the Task 7 parser consumes:

- Line 1: `§ <section>. <heading>` (e.g. `§ 2695.7. Standards for Prompt, Fair and Equitable Settlements`); if a section has no caption, `§ <section>.`
- Lead-in text (if any) on following lines, before the first marker.
- Each `(a)`/`(1)`/`(A)` marker starts its own line, followed by a single space and its text.
- Wrap continuation text onto following lines, but **never start a continuation line with `(`** (the parser treats a leading `(…)` as a marker and will throw — keep parentheticals mid-line).
- Preserve cross-reference phrases verbatim (e.g. "as defined in Section 2695.2").
- Use LF line endings; no trailing whitespace.

File naming: statute → `ins-code-790.03.txt`; regs → `10-ccr-2695.NN.txt` with `NN` zero-padded (`01`…`14`).

- [ ] **Step 4: Write `SOURCES.md`**

`corpus/ca/raw/SOURCES.md` — a table listing, per section: citation, source URL, retrieval date (2026-06-06), and a one-line licensing note (public domain under the edicts-of-government doctrine; enacted text only; NAIC Model Laws not used).

- [ ] **Step 5: Write `manifest.json`**

`corpus/ca/structured/manifest.json` — `{ corpus: "ca", asOf: "2026-06-06", version: "1", sections: [...] }` with one entry per existing section: `{ file, instrument, section, url, retrievedDate, sourceDocVersion }`. `file` is the basename without extension (e.g. `10-ccr-2695.07`); `section` is the citation section (e.g. `2695.7`); `sourceDocVersion` is `"1"` for this initial capture.

- [ ] **Step 6: Commit the raw corpus**

```bash
git add corpus/ca/raw corpus/ca/structured/manifest.json
git commit -m "feat(corpus): stage cleaned CA §790.03 + 10 CCR §2695 raw text + provenance"
```

---

## Task 13: Generate the structured corpus and make validation green

**Files:**

- Create: `corpus/ca/structured/*.json` (generated)
- Create: `src/ingest/corpus.validate.test.ts`

- [ ] **Step 1: Generate structured JSON**

Run: `pnpm run parse:corpus`
Expected: one `parsed <file> -> N top-level subsections` line per section; `corpus/ca/structured/*.json` created.
If the parser throws on an unrecognized marker, fix the cleaning in the offending raw file (Task 12 rules) — or, if the corpus genuinely uses a marker style not yet supported (e.g. roman-numeral clauses), extend `src/ingest/markers.ts` (add the kind + rank) and its test, then re-run. Re-run until all sections parse.

- [ ] **Step 2: Write the real-corpus validation test**

`src/ingest/corpus.validate.test.ts`:

```ts
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateCorpus } from './validate-corpus'

describe('CA corpus', () => {
  it('is faithful, schema-valid, and fully covered', () => {
    const result = validateCorpus(join(process.cwd(), 'corpus', 'ca'))
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })
})
```

- [ ] **Step 3: Run the full validation**

Run: `pnpm run validate:corpus`
Expected: PASS. If `errors` is non-empty, the message names the section and failure (round-trip / schema / coverage / citation) — fix the raw cleaning or re-run `parse:corpus`, then re-validate. Iterate to green.

- [ ] **Step 4: Run the whole test suite**

Run: `pnpm test`
Expected: all suites green (schema, citation, markers, parse-section, serialize, normalize, validate-corpus, corpus.validate).

- [ ] **Step 5: Commit the structured corpus**

```bash
git add corpus/ca/structured src/ingest/corpus.validate.test.ts
git commit -m "feat(corpus): generate + validate structured citation trees for CA corpus"
```

---

## Task 14: Final green gate

- [ ] **Step 1: Run every gate**

Run: `pnpm run lint && pnpm run typecheck && pnpm test && pnpm run build`
Expected: all four exit 0. The build must succeed and must not bundle `corpus/` (it lives outside `src/`).

- [ ] **Step 2: Confirm corpus is excluded from the Worker bundle**

Run: `grep -rl "2695" dist 2>/dev/null || echo "corpus text not found in dist (expected)"`
Expected: prints `corpus text not found in dist (expected)`.

- [ ] **Step 3: Final commit (if any lint/format fixups were made)**

```bash
git add -A
git commit -m "chore: M1 corpus slice green (lint + typecheck + test + build)" || echo "nothing to commit"
```

---

## Notes for the implementer

- **Why `serialize(structured) === raw`, not the other way:** the committed raw `.txt` is the source of truth. The validator proves the structured tree can faithfully reproduce it, so a hand-edit to the JSON that diverges from the law is caught.
- **Loud failure is intentional.** If `parse:corpus` throws on a marker, that is the design working — the corpus has a structure the parser doesn't model yet. Fix the cleaning or extend `markers.ts`; never silence it.
- **Deferred (do not build here):** chunking/size/overlap (D13/D5), contextual prefixes, embedding, BM25/FTS, Postgres/pgvector/Hyperdrive, the DOI exam golden set (M3), cross-reference resolution (D3 loop), New York (D12).

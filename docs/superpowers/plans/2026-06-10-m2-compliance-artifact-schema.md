# M2 Compliance-Artifact Schema Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use
> superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the v1 structured compliance artifact — a Zod `ComplianceRegister`
schema, a committed seed fixture, and offline validation — as the data foundation
the rest of M2 (answer cards, diff, audit, MCP) reads.

**Architecture:** A new DB-free `src/artifact` domain (D8). A `ComplianceRegister`
is rows of `{ clauseRef, clauseText, controllingCitations, status, notes }`, where
`controllingCitations` reuses `citationPathSchema` from `#/shared` and `status` is
`conforms | conflict | not_assessed`. Schema-expressed invariants (assessed ⇒ ≥1
citation; unique row ids). A hand-authored seed register (fabricated insurer SOP
mapped to **real** CA citations) is validated against the schema and cross-checked
so every citation resolves to an actual node in the committed corpus. No
persistence, UI, diff, or audit — those are later slices.

**Tech Stack:** TypeScript, Zod v4, Vitest, oxlint + oxfmt. Reuses
`#/shared` (`citationPathSchema`, `corpusDocumentSchema`, `formatCitation`,
`CorpusNode`).

**Spec:**
[docs/superpowers/specs/2026-06-10-m2-compliance-artifact-schema-design.md](../specs/2026-06-10-m2-compliance-artifact-schema-design.md)

---

## File Structure

| File                                                    | Responsibility                                                             |
| ------------------------------------------------------- | -------------------------------------------------------------------------- |
| `src/artifact/register-schema.ts` (new)                 | Zod schemas + inferred types for the compliance register and its rows.     |
| `src/artifact/index.ts` (new)                           | Public surface for `#/artifact` (re-exports schemas + types).              |
| `src/artifact/fixtures/acme-first-party-sop.json` (new) | The committed, hand-authored seed register (synthetic SOP, real cites).    |
| `src/artifact/register-schema.test.ts` (new)            | Schema unit tests (round-trip, enum, invariants) — offline, no DB.         |
| `src/artifact/seed.validate.test.ts` (new)              | Fixture validates against schema + every citation resolves against corpus. |
| `package.json` (modify)                                 | Add `#/artifact` import alias + `validate:register` script.                |
| `.oxlintrc.json` (modify)                               | Add `artifact` to the D8 import-boundary regex.                            |
| `README.md` (modify)                                    | Tick the slice-1 roadmap checkbox.                                         |

All five `src/artifact` files have one clear responsibility; the schema file is the
only one with logic, and it stays small. Tests live beside source, per project
convention.

---

### Task 1: Register schema + unit tests

**Files:**

- Create: `src/artifact/register-schema.ts`
- Test: `src/artifact/register-schema.test.ts`

- [ ] **Step 1: Write the failing test**

Create `src/artifact/register-schema.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import {
  complianceRegisterSchema,
  conformanceStatusSchema,
  registerRowSchema,
} from './register-schema'

// A minimal valid register: one assessed (cited) row + one unmapped not_assessed row.
const validRegister = {
  artifactId: 'test-sop',
  title: 'Test SOP',
  jurisdiction: 'CA',
  version: '1',
  synthetic: true,
  provenanceNote: 'Synthetic test fixture.',
  rows: [
    {
      id: 'r1',
      clauseRef: '§1 Acknowledgement',
      clauseText: 'We acknowledge a claim within 15 calendar days.',
      controllingCitations: [
        {
          jurisdiction: 'CA',
          instrument: '10 CCR',
          section: '2695.5',
          subsectionPath: ['e', '1'],
        },
      ],
      status: 'conforms',
    },
    {
      id: 'r2',
      clauseRef: '§2 Internal log',
      clauseText: 'We record suspected-fraud referrals internally.',
      controllingCitations: [],
      status: 'not_assessed',
    },
  ],
}

describe('conformanceStatusSchema', () => {
  it('accepts the three statuses', () => {
    for (const s of ['conforms', 'conflict', 'not_assessed']) {
      expect(conformanceStatusSchema.safeParse(s).success).toBe(true)
    }
  })

  it('rejects an unknown status', () => {
    expect(conformanceStatusSchema.safeParse('maybe').success).toBe(false)
  })
})

describe('complianceRegisterSchema', () => {
  it('accepts a well-formed register', () => {
    expect(complianceRegisterSchema.safeParse(validRegister).success).toBe(true)
  })

  it('accepts a not_assessed row with zero citations (unmapped clause)', () => {
    const unmappedOnly = { ...validRegister, rows: [validRegister.rows[1]] }
    expect(complianceRegisterSchema.safeParse(unmappedOnly).success).toBe(true)
  })

  it('rejects an assessed row (conforms/conflict) with zero citations', () => {
    const noCite = {
      ...validRegister,
      rows: [{ ...validRegister.rows[0], controllingCitations: [] }],
    }
    expect(complianceRegisterSchema.safeParse(noCite).success).toBe(false)
  })

  it('rejects duplicate row ids', () => {
    const dup = {
      ...validRegister,
      rows: [validRegister.rows[0], { ...validRegister.rows[0] }],
    }
    expect(complianceRegisterSchema.safeParse(dup).success).toBe(false)
  })

  it('rejects synthetic: false', () => {
    expect(
      complianceRegisterSchema.safeParse({ ...validRegister, synthetic: false })
        .success,
    ).toBe(false)
  })
})

describe('registerRowSchema', () => {
  it('rejects an unknown status on a row', () => {
    expect(
      registerRowSchema.safeParse({ ...validRegister.rows[0], status: 'maybe' })
        .success,
    ).toBe(false)
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run src/artifact/register-schema.test.ts`
Expected: FAIL — Vitest cannot resolve `./register-schema` ("Failed to resolve
import" / module not found).

- [ ] **Step 3: Write the schema**

Create `src/artifact/register-schema.ts`:

```ts
import { z } from 'zod'
import { citationPathSchema } from '#/shared'

export const conformanceStatusSchema = z.enum([
  'conforms',
  'conflict',
  'not_assessed',
])
export type ConformanceStatus = z.infer<typeof conformanceStatusSchema>

/** One register row: an insurer SOP/policy clause, the law it is controlled by, and
 *  the recorded conformance assessment. `clauseText` is what a slice-3 diff edits. */
export const registerRowSchema = z
  .object({
    id: z.string().min(1),
    clauseRef: z.string().min(1),
    clauseText: z.string().min(1),
    // Structured citations (reused from #/shared), not formatted strings — so they
    // are validatable against the corpus and filterable by section for the impact view.
    controllingCitations: z.array(citationPathSchema),
    status: conformanceStatusSchema,
    notes: z.string().min(1).optional(),
  })
  // Assessed ⇒ cited: you cannot judge conformance against nothing. A not_assessed
  // row may carry zero citations (unmapped) or some (mapped, awaiting judgment).
  .refine(
    (row) =>
      row.status === 'not_assessed' || row.controllingCitations.length >= 1,
    {
      message:
        'an assessed row (conforms/conflict) must carry at least one controlling citation',
      path: ['controllingCitations'],
    },
  )
export type RegisterRow = z.infer<typeof registerRowSchema>

export const complianceRegisterSchema = z
  .object({
    artifactId: z.string().min(1),
    title: z.string().min(1),
    jurisdiction: z.literal('CA'),
    version: z.string().min(1),
    // Honesty flag — this is never a real insurer filing.
    synthetic: z.literal(true),
    provenanceNote: z.string().min(1),
    rows: z.array(registerRowSchema).min(1),
  })
  // Row ids are unique so a row id is a stable diff/audit target in later slices.
  .refine(
    (reg) => new Set(reg.rows.map((r) => r.id)).size === reg.rows.length,
    {
      message: 'row ids must be unique within a register',
      path: ['rows'],
    },
  )
export type ComplianceRegister = z.infer<typeof complianceRegisterSchema>
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `pnpm exec vitest run src/artifact/register-schema.test.ts`
Expected: PASS (all cases across the three describe blocks).

- [ ] **Step 5: Typecheck the new file**

Run: `pnpm exec tsc --noEmit`
Expected: no errors.

- [ ] **Step 6: Commit**

```bash
git add src/artifact/register-schema.ts src/artifact/register-schema.test.ts
git commit -m "feat(artifact): compliance-register Zod schema + unit tests"
```

---

### Task 2: Public surface + domain wiring

**Files:**

- Create: `src/artifact/index.ts`
- Modify: `package.json` (imports + scripts)
- Modify: `.oxlintrc.json` (import-boundary regex)

- [ ] **Step 1: Create the public surface**

Create `src/artifact/index.ts`:

```ts
// Public surface for the artifact domain (#/artifact).
export {
  conformanceStatusSchema,
  registerRowSchema,
  complianceRegisterSchema,
} from './register-schema'
export type {
  ConformanceStatus,
  RegisterRow,
  ComplianceRegister,
} from './register-schema'
```

- [ ] **Step 2: Add the `#/artifact` import alias and the `validate:register` script**

In `package.json`, add the `#/artifact` entry to `imports` (before the `#/*`
catch-all):

```jsonc
"imports": {
  "#/shared": "./src/shared/index.ts",
  "#/ingest": "./src/ingest/index.ts",
  "#/artifact": "./src/artifact/index.ts",
  "#/*": "./src/*"
},
```

And add the `validate:register` script after `validate:chunks` in `scripts`:

```jsonc
"validate:chunks": "vitest run src/ingest/chunks.validate.test.ts",
"validate:register": "vitest run src/artifact/seed.validate.test.ts",
```

- [ ] **Step 3: Extend the D8 import-boundary rule to cover `artifact`**

In `.oxlintrc.json`, add `artifact` to the `no-restricted-imports` regex (the line
currently reads `^#/(shared|ingest|retrieval|agent|evals|observability)/.+`):

```jsonc
"regex": "^#/(shared|ingest|retrieval|artifact|agent|evals|observability)/.+",
```

- [ ] **Step 4: Format the edited config + verify the gate**

Run: `pnpm run format && pnpm run typecheck && pnpm run lint && pnpm run format:check`
Expected: all green. (`format` runs `oxlint --fix && oxfmt`; the rest is the
no-behavior wiring check. `seed.validate.test.ts` does not exist yet — that is
fine; this task touches no tests.)

- [ ] **Step 5: Commit**

```bash
git add src/artifact/index.ts package.json .oxlintrc.json
git commit -m "chore(artifact): public surface, #/artifact alias, boundary rule, validate:register script"
```

---

### Task 3: Seed fixture + corpus-resolution validation

**Files:**

- Create: `src/artifact/seed.validate.test.ts`
- Create: `src/artifact/fixtures/acme-first-party-sop.json`

- [ ] **Step 1: Write the failing validation test**

Create `src/artifact/seed.validate.test.ts`:

```ts
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { corpusDocumentSchema, formatCitation } from '#/shared'
import type { CorpusNode } from '#/shared'
import { complianceRegisterSchema } from './register-schema'

// Build the set of every citation present in the committed corpus, keyed by the
// canonical formatCitation(path) of each node — so resolution compares structured
// paths, never hand-written strings (no "§ 2695" vs "§2695" drift).
function collectCorpusCitations(structuredDir: string): Set<string> {
  const keys = new Set<string>()
  const walk = (node: CorpusNode): void => {
    keys.add(formatCitation(node.path))
    for (const child of node.children) walk(child)
  }
  for (const file of readdirSync(structuredDir)) {
    if (file === 'manifest.json' || !file.endsWith('.json')) continue
    const json: unknown = JSON.parse(
      readFileSync(join(structuredDir, file), 'utf8'),
    )
    walk(corpusDocumentSchema.parse(json).root)
  }
  return keys
}

const seedPath = join(
  process.cwd(),
  'src',
  'artifact',
  'fixtures',
  'acme-first-party-sop.json',
)
const seedJson: unknown = JSON.parse(readFileSync(seedPath, 'utf8'))

describe('seed compliance register', () => {
  it('validates against the ComplianceRegister schema', () => {
    expect(complianceRegisterSchema.safeParse(seedJson).success).toBe(true)
  })

  it('cites only provisions that exist in the corpus', () => {
    const register = complianceRegisterSchema.parse(seedJson)
    const corpus = collectCorpusCitations(
      join(process.cwd(), 'corpus', 'ca', 'structured'),
    )
    const unresolved: Array<string> = []
    for (const row of register.rows) {
      for (const path of row.controllingCitations) {
        const key = formatCitation(path)
        if (!corpus.has(key)) unresolved.push(`${row.id}: ${key}`)
      }
    }
    expect(unresolved).toEqual([])
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm exec vitest run src/artifact/seed.validate.test.ts`
Expected: FAIL — `ENOENT: no such file or directory` for
`acme-first-party-sop.json` (the fixture is not created yet).

- [ ] **Step 3: Create the seed fixture**

Create `src/artifact/fixtures/acme-first-party-sop.json`. Every `controllingCitations`
entry below is a verified real node in the committed corpus (`§2695.5(e)(1)`,
`§2695.5(e)(2)`, `§2695.7(b)`, `§2695.7(b)(1)`, `§2695.7(h)`, `§790.03(h)(13)`):

```json
{
  "artifactId": "acme-first-party-claims-sop",
  "title": "ACME Mutual — First-Party Claims-Handling SOP",
  "jurisdiction": "CA",
  "version": "2026-06-10",
  "synthetic": true,
  "provenanceNote": "Illustrative artifact for demonstration. The SOP clause text is fabricated; the controlling citations are real California law (Cal. Ins. Code § 790.03 and 10 CCR § 2695). Conformance judgments are illustrative and not legal advice.",
  "rows": [
    {
      "id": "ack-timeline",
      "clauseRef": "§1.2 Claim acknowledgement",
      "clauseText": "We acknowledge receipt of a claim within 20 calendar days of notice.",
      "controllingCitations": [
        {
          "jurisdiction": "CA",
          "instrument": "10 CCR",
          "section": "2695.5",
          "subsectionPath": ["e", "1"]
        }
      ],
      "status": "conflict",
      "notes": "Reg requires acknowledgement within 15 calendar days; the clause allows 20."
    },
    {
      "id": "comms-response",
      "clauseRef": "§1.4 Communication response",
      "clauseText": "We respond to claimant communications within 15 calendar days.",
      "controllingCitations": [
        {
          "jurisdiction": "CA",
          "instrument": "10 CCR",
          "section": "2695.5",
          "subsectionPath": ["e", "2"]
        }
      ],
      "status": "conforms"
    },
    {
      "id": "accept-deny-window",
      "clauseRef": "§2.1 Accept/deny decision",
      "clauseText": "We accept or deny a claim within 40 calendar days after receiving proof of claim.",
      "controllingCitations": [
        {
          "jurisdiction": "CA",
          "instrument": "10 CCR",
          "section": "2695.7",
          "subsectionPath": ["b"]
        }
      ],
      "status": "conforms"
    },
    {
      "id": "denial-basis",
      "clauseRef": "§2.3 Denial letter contents",
      "clauseText": "Denial letters cite the policy provision the denial relies upon.",
      "controllingCitations": [
        {
          "jurisdiction": "CA",
          "instrument": "10 CCR",
          "section": "2695.7",
          "subsectionPath": ["b", "1"]
        },
        {
          "jurisdiction": "CA",
          "instrument": "Ins. Code",
          "section": "790.03",
          "subsectionPath": ["h", "13"]
        }
      ],
      "status": "conflict",
      "notes": "Reg requires the factual and legal basis (statutory/regulatory), not only the policy provision."
    },
    {
      "id": "payment-timeline",
      "clauseRef": "§2.5 Payment issuance",
      "clauseText": "We issue payment within 30 calendar days of accepting a claim.",
      "controllingCitations": [
        {
          "jurisdiction": "CA",
          "instrument": "10 CCR",
          "section": "2695.7",
          "subsectionPath": ["h"]
        }
      ],
      "status": "conforms"
    },
    {
      "id": "fraud-referral-log",
      "clauseRef": "§3.1 Internal fraud log",
      "clauseText": "Suspected-fraud referrals are recorded in the internal claims log.",
      "controllingCitations": [],
      "status": "not_assessed",
      "notes": "No controlling provision mapped yet."
    }
  ]
}
```

- [ ] **Step 4: Format the fixture (committed JSON must be an oxfmt fixed point)**

Run: `pnpm exec oxfmt src/artifact/fixtures/acme-first-party-sop.json`
Expected: the file is normalized (e.g. inline short arrays); no error.

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm exec vitest run src/artifact/seed.validate.test.ts`
Expected: PASS — both tests (schema-valid; all citations resolve).

> If "cites only provisions that exist in the corpus" fails, the printed
> `unresolved` array names the offending `rowId: citation`. Fix the citation in
> the fixture to a real corpus node (cross-check against
> `corpus/ca/structured/*.json`); do **not** weaken the test.

- [ ] **Step 6: Run the named validation script**

Run: `pnpm run validate:register`
Expected: PASS (same two tests via the project script).

- [ ] **Step 7: Commit**

```bash
git add src/artifact/seed.validate.test.ts src/artifact/fixtures/acme-first-party-sop.json
git commit -m "feat(artifact): seed compliance register + corpus-resolution validation"
```

---

### Task 4: Roadmap update + full-gate verification

**Files:**

- Modify: `README.md` (roadmap checkbox)

- [ ] **Step 1: Tick the slice-1 roadmap box**

In `README.md`, under the M2 list, change the first slice line from unchecked to
checked:

```md
- [x] Structured compliance-artifact schema (register row / SOP clause)
```

- [ ] **Step 2: Format the doc**

Run: `pnpm exec oxfmt README.md`
Expected: no error (likely a no-op).

- [ ] **Step 3: Run the full canonical gate**

Run: `pnpm check`
Expected: green — `typecheck`, `lint`, `format:check`, and `test` (the new
`register-schema.test.ts` + `seed.validate.test.ts` included) all pass.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: mark M2 compliance-artifact-schema slice complete in roadmap"
```

---

## Notes / follow-ups (not slice-1 tasks)

- **DECISIONS.md:** per the project convention that DECISIONS is a living deliverable,
  consider adding a `D23` entry recording the resolved artifact-shape decision
  (v1 structured artifact = compliance register; status is a persisted human-approved
  assessment; mapped/assessed are orthogonal axes). Cheap to add when opening the PR;
  the spec already records the reasoning. Left out of the core tasks to keep the slice
  tight.
- **Slice-2 handoff:** the `#/artifact` public surface + the bundled
  `fixtures/acme-first-party-sop.json` are what the answer-card / impact-view slice
  imports; the `formatCitation`-keyed resolution used here is the same join the impact
  view runs ("which register rows cite a section the answer cited?").
- **Finishing:** after Task 4, use `superpowers:finishing-a-development-branch` to open
  the PR for `m2/compliance-artifact-schema`.

---

## Self-Review

**Spec coverage.** Every spec section maps to a task: module layout + `#/artifact`
alias + boundary rule (Task 2); the data contract + schema-expressed invariants
(Task 1); the seed scenario with real citations (Task 3); offline validation incl.
the citation-resolves-against-corpus check (Task 3); `validate:register` script
(Task 2). "Status semantics" and "orthogonal axes" are documentation that constrains
later slices — correctly nothing to implement here, and the seed exercises the
orthogonal case (the unmapped `fraud-referral-log` row is `not_assessed` with zero
citations). Out-of-scope items (persistence, diff, audit, MCP, UI) have no tasks, as
intended.

**Placeholder scan.** No TBD/TODO; every code and command step is concrete and
complete; the six seed citations are individually verified against the corpus grep.

**Type consistency.** `conformanceStatusSchema` / `ConformanceStatus`,
`registerRowSchema` / `RegisterRow`, `complianceRegisterSchema` / `ComplianceRegister`
are named identically across the schema (Task 1), the public surface (Task 2), and
both test files (Tasks 1, 3). Field names (`controllingCitations`, `clauseText`,
`provenanceNote`, `synthetic`, `subsectionPath`) match the schema, the seed fixture,
and the tests. The resolution key is `formatCitation(path)` on both the corpus side
and the row side.

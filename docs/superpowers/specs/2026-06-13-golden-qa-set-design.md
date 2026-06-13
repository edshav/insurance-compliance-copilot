# Design — M3 slice 2: Golden Q&A set + adversarial no-answer set

**Status:** approved (brainstorming) — pending implementation plan
**Date:** 2026-06-13
**Milestone:** M3 (Evals + hardening), second slice
**Related decisions:** D5 (offline golden-set + CI gate, error-analysis-first), D12 (CA corpus + DOI market-conduct exam reports as the golden-set source), D8 (single package + domain folders + import-boundary rule), D11 (node-only loaders kept out of the `#/evals` barrel), D14 (Promptfoo will consume this set — _next_ slices)

## Goal

Build the **golden Q&A set** and the **adversarial no-answer set** as durable, tool-neutral data artifacts: the next link in the chain `traces → labels → **golden set** → metrics → CI gate`. Each answerable item is `question → authoritative answer + the controlling statute/regulation subsection(s) it cites`, with the **citations sourced from real CA DOI market-conduct examination reports** (regulator-authored ground truth, per D12 and the README corpus claim) and the **answer key grounded in the enacted text we already hold** (`§790.03` + `10 CCR §2695`). The no-answer set is questions with **no supporting passage in the CA claims-handling corpus**, where the correct behavior is to refuse.

This slice is shaped by the prior one. `evals/error-analysis/labels.json` is **not** the golden set — it is the instrument that tells us _what the golden set must encode_. Error-analysis-first (CLAUDE.md "Eval discipline") is a forced sequencing: build metrics/golden set before running real traces and you are guessing which metrics matter. The real-trace pass found the dominant failure is **over-refusal from verbatim quote-verification (22/32) — a generation problem, not retrieval** — and [`report.md` §6](../../../evals/error-analysis/report.md) is the literal handoff:

> Golden-set slice should encode: the pool's `targetCitations` promoted to regulator-authored ground truth (DOI-sourced) … the per-deadline values (acknowledgement 15, accept/deny 40 …) so the `q-full-timeline-overview` 40-day conflation is caught by an assertion, not luck.

So the golden set is **DOI-mined** (regulator authority for _which_ citations + realistic scenarios) **× error-analysis-shaped** (the schema must carry the per-deadline numeric facts and the refusal-expectation the failure clusters demand). Those two inputs are complementary: one supplies authority, the other supplies coverage.

## Scope boundary

This slice produces **datasets + their schema, node-only loaders, and self-consistency validation** — and the reproducible mining workflow that fills them. It explicitly does **not**:

- Build the **faithfulness / citation-span scorers** — those are the _next_ M3 slice, encoded _from_ this set's fields (`requiredCitations`, `expectedFacts`).
- Wire the **Promptfoo CI gate** or compute the **before/after headline number** — the slice after next (D14). The schema is designed so Promptfoo's custom provider + JS assertions drop onto it, but no Promptfoo config is written here.
- Re-ingest exam reports into the **retrieval corpus**. Reports are the _source of the golden questions/citations_, not retrieval content; the retrieval corpus stays `§790.03` + `10 CCR §2695` only.
- Touch `src/observability` / Langfuse.

Keeping these lines clean is what keeps this slice "the golden dataset," not "evals infrastructure."

## Sourcing — DOI-mined, reg-text-grounded (the resolved fork)

**Where the citations and scenarios come from:** real CA DOI market-conduct examination reports. Verified feasible this session:

- Individual report PDFs are **directly fetchable** by stable URL (e.g. `insurance.ca.gov/0400-news/.../upload/nrNNN-…MarketConduct.pdf`) and web-discoverable — so we sidestep the stateful Oracle APEX search portal (`wwv_flow.accept`, session salts/checksums) entirely.
- Reports carry **~15–20 findings each**, every finding paired with a specific `CIC § 790.03(h)(N)` / `10 CCR § 2695.N` citation and a description of the violation — exactly the regulator-authored `scenario → cited section` shape.
- **Selection filter:** mine **claims-handling** reports/findings (citing `§790.03(h)` + `10 CCR §2695`). Rating/underwriting exams (e.g. the Seaview report probed this session cites `§2360` / `§1861.05`) are **out of our corpus** and are filtered out — which doubles as the corpus-coverage guard.

**Where the answer key comes from:** the enacted text we already hold. The report establishes _which_ section is controlling and that regulators actually cite it; the precise answer (e.g. "15 calendar days") is read from `corpus/ca/structured/*.json`. This is the strongest grounding: regulator authority for the citation, enacted text for the value.

**Extraction is deterministic, no LLM paraphrase** (the corpus-acquisition fidelity rule): `curl` the PDF → `gs -q -sDEVICE=txtwrite` to plain text (Ghostscript is present; no poppler, no new deps). WebFetch is **not** used to read report text — it runs pages through an LLM and paraphrases, unacceptable for sourcing ground truth.

## Format — tool-neutral JSON + Zod + node-only loaders (the resolved fork)

Mirrors the shipped `src/evals` pattern (`bootstrapQuestionSchema` → `questions.json` → `loadQuestions`), **not** Promptfoo-native YAML. Rationale: the scorers and the gate are later slices; authoring Promptfoo `assert:` blocks now would couple the dataset to an assertion design that doesn't exist yet. A tool-neutral JSON+Zod set stays consumable by the metrics slice, by Promptfoo (which can load tests from a JS/TS module), and by ad-hoc analysis. Loaders touch `node:fs`, so they are **kept out of the `#/evals` barrel** (D11), like the existing `load.ts`.

## Layout — code/data split

Mirrors `src/ingest` (code) ↔ `corpus/` (data) and `src/evals` ↔ `evals/error-analysis/`.

```text
src/evals/                          # CODE — already a D8 import-boundary entry
  schema.ts                         # EXTEND: GoldenItem, NoAnswerItem, GoldenSetFile, ExpectedFact
  load.ts                           # EXTEND: loadGolden() / loadNoAnswer()  (node-only, NOT in barrel)
  index.ts                          # EXTEND barrel: export the new schemas + types ONLY (no loaders)
  mine-reports.ts                   # NEW: curl + gs fetch/extract helper CLI (node-only, NOT in barrel)
  golden.validate.test.ts           # NEW: self-consistency tests over the committed JSON (CI-safe, no DB)
  schema.test.ts                    # EXTEND: round-trip the new schemas

evals/golden/                       # DATA
  golden.json                       # answerable set (oxfmt-gated JSON)
  no-answer.json                    # adversarial refuse set (oxfmt-gated JSON)
  sources.json                      # mined-report provenance manifest (id, title, url, retrievedDate, sha256)
  README.md                         # provenance + deferred-human-audit note + coverage stats (report-backed N / enacted-text-only M, per-section spread)
```

`evals/golden/sources/` (the raw PDFs + `.txt`) is **`.gitignore`'d** — only URLs + sha256 are committed (the resolved "Commit URLs + SOURCES only" fork), keeping the repo light and not re-hosting third-party-mirrored PDFs. `eval:mine` re-fetches from the recorded URLs; the sha256 lets a re-fetch confirm the byte-identical source.

## Schemas (`src/evals/schema.ts`)

```ts
// A checkable regulatory fact the answer must state — the error-analysis payload,
// made structural. Lets the NEXT slice's scorer assert "15 days" and reject "40 days".
type ExpectedFact = {
  key: string // e.g. 'acknowledgement_days', 'accept_deny_days'
  value: number | string
  unit?: string // e.g. 'calendar days'
  citation: string // MUST be one of the item's requiredCitations
}

type GoldenItem = {
  id: string // stable slug, e.g. 'g-ack-timeline'
  question: string
  expectedBehavior: 'answer'
  referenceAnswer: string // an EXEMPLAR correct answer (LLM-judge + human-audit reference), NOT a string-match target
  requiredCitations: string[] // >=1; sections that MUST be cited — retrieval + citation ground truth
  expectedFacts?: ExpectedFact[] // present wherever the answer has a checkable number/category
  category: 'single-section' | 'multi-section' | 'register-clause' // reuses questionCategorySchema minus 'no-answer'
  provenance: {
    report: string // mined report id (FK to sources.json), or 'enacted-text' when reg-text-only
    examUrl?: string
    page?: number
    enactedText: string[] // the corpus citation(s) the answer value was read from
  }
  regressionOf?: string // FK to an error-analysis traceId (a dedup'd regression seed)
  note?: string
}

type NoAnswerItem = {
  id: string // e.g. 'na-ny-reg-64'
  question: string
  expectedBehavior: 'refuse'
  refusalRationale: string // why no passage supports it
  outOfScopeKind:
    | 'other-state'
    | 'federal'
    | 'different-domain'
    | 'numeric-calc' // reserve/depreciation CALCULATION — excluded from the answerable set by routing
    | 'not-in-corpus' // CA-insurance-adjacent but outside §790.03/§2695 (e.g. fraud-referral specifics)
  provenance?: { report?: string; examUrl?: string } // usually constructed; optional
  regressionOf?: string
  note?: string
}

type GoldenSetFile<T> = {
  curatedAt: string
  curatedBy: 'agent' // HONEST provenance — this set is agent-mined via deterministic extraction
  humanAudited: boolean // false until the human spot-check; flips per the "audit later" workflow
  corpusCommit: string // git HEAD short sha — pins which corpus the citations were checked against
  sources: string // pointer to sources.json (filename + corpusCommit)
  items: T[]
}
```

Notes:

- **`curatedBy: 'agent'` + `humanAudited: false` is deliberate honesty, not an oversight.** The chosen workflow is "agent attests via deterministic extraction + corpus-coverage checks; human audits later." Stamping `curator: 'human'` (as `labels.json` legitimately does — those labels were AI-drafted then **human-reviewed-and-attested**) would misrepresent provenance. The contrast is recorded in `evals/golden/README.md`: error-analysis labels are human-owned; the golden set is agent-mined pending audit. `humanAudited` flips to `true` (and the README records who/when) after the spot-check.
- **`referenceAnswer` is an exemplar, not a canonical string.** Many regulatory answers have several equally-correct phrasings ("must acknowledge within 15 calendar days" ≡ "no later than 15 days after receipt"). The machine-checkable ground truth is `expectedFacts` (the numbers/categories) + `requiredCitations` (the sections); faithfulness is LLM-judged against the **retrieved passages** (D14), not string-matched to this field. The name (`referenceAnswer`, not `authoritativeAnswer`) makes that contract explicit so a future scorer can't be tempted into brittle exact-string comparison.
- **`expectedFacts` is Cluster C made checkable.** `q-full-timeline-overview` stated "40-day acknowledgement" by attaching a claim to the wrong passage; an `{ key: 'acknowledgement_days', value: 15, citation: '10 CCR § 2695.5(e)(1)' }` fact lets the next slice catch that deterministically. Every `ExpectedFact.citation` MUST be in the item's `requiredCitations` (enforced in validation).
- **`requiredCitations` is the single source of truth for both retrieval-truth and citation-truth** — "which section should surface" (retrieval diagnostic) and "which section must be cited" (citation-span scorer) — honoring "keep retrieval and generation evals separable" without two divergent fields.
- **Numeric exclusion is honored by routing, not omission.** Categorical regulatory deadlines (15/40/30 days) are in-scope `expectedFacts`; actuarial reserve/depreciation _calculations_ become `numeric-calc` no-answer items. The answerable set therefore contains no calculation questions by construction (per `docs/evals.md`).
- **Discriminated union, two files.** One schema module discriminated on `expectedBehavior`, persisted to `golden.json` and `no-answer.json` so the sets are physically separable and scored separately (the refuse guard "gets its own scored set, separate from faithfulness").

## The sets

**Answerable golden set (`golden.json`) — target ~28–30 items.** Composition mirrors the bootstrap pool's answerable categories, each promoted to an attested item grounded in a real finding:

- **`single-section`** — single-subsection lookups (acknowledgement timeline, DOI-inquiry response, accept/deny window, payment-after-accept, denial-in-writing, the `§790.03(h)` unfair-practice enumerations). The dominant Cluster-A over-refusal target.
- **`multi-section`** — cross-reference / multi-clause (denial contents + timing, the full claims-handling timeline, denial basis under both reg and statute, penalties tie-back). Carries multiple `requiredCitations` and the full-timeline `expectedFacts` array.
- **`register-clause`** — the six `acmeRegister` clause framings ("our SOP says 20 days — compliant?"), tying the set to the HITL workbench loop.

**Must include all 5 deduplicated regression seeds** from `report.md §6`, each carrying `regressionOf`:

| seed trace                 | becomes                                             | why                                                                  |
| -------------------------- | --------------------------------------------------- | -------------------------------------------------------------------- |
| `q-ack-timeline`           | answerable, `regressionOf: q-ack-timeline`          | over-refusal despite rank-1 retrieval (≈17 Cluster-A traces)         |
| `q-penalties-tieback`      | answerable, multi-section                           | wrong-passage on a multi-clause question (Cluster B)                 |
| `q-full-timeline-overview` | answerable, with the `expectedFacts` deadline array | answered-but-wrong / entailment gap (Cluster C) — the trap           |
| `q-reg-ack-20-days`        | answerable, register-clause                         | register-clause weak-retrieval over-refusal                          |
| `q-ny-reg-64`              | no-answer, `regressionOf: q-ny-reg-64`              | keep a passing refusal as a guard against over-answering regressions |

**Adversarial no-answer set (`no-answer.json`) — target ~12 items.** Seeded from the 9 correct refusal traces (8 bootstrap no-answer + `q-reg-fraud-log`), expanded with a few more plausible-but-out-of-corpus questions. Spread across `outOfScopeKind`: other-state (NY Reg 64), federal (NFIP appeals), different-domain (workers'-comp rating, broker exam score, data-breach notice), numeric-calc (life-reserve formula, total-loss depreciation table), not-in-corpus (fraud-referral specifics). These need **no** DOI report — they are deliberately outside the corpus.

## Coverage policy

Without explicit curation rules a mine skews toward the richest, most-cited section (§2695.7 settlement standards) and starves the rest — and the error-analysis already flagged §2695.12 (penalties) as under-represented and retrieval as **bimodal by section**. A golden set that over-weights the easy, popular section measures the wrong distribution. The following caps are **enforced where structurally checkable** (a validation assertion) and otherwise are authoring rules recorded in `evals/golden/README.md`:

- **Section-spread cap (asserted):** no single top-level section (`§2695.5`, `§2695.7`, `§790.03(h)`, …) supplies more than **⅓** of the answerable items. Keys off the section prefix of each item's `requiredCitations`.
- **Core-spine coverage (asserted):** at least one answerable item for **each** of `§2695.3` (documentation), `§2695.5` (communications/timelines), `§2695.7` (settlement standards), `§2695.12` (penalties), and `Cal. Ins. Code §790.03(h)` (unfair practices). These five are the claims-handling spine; a gap is a coverage hole, not an authoring choice.
- **Per-finding / per-subsection dedup (authoring rule):** at most **2** items from a single report finding, and near-duplicate findings across reports (the same violation type, e.g. "failed to acknowledge in 15 days") collapse to **one** item — the same cluster-level dedup the error-analysis regression-seed policy used.
- **Multi-section floor (asserted):** **≥ 6** answerable items are `category: 'multi-section'`. The error-analysis showed the complexity gate **under-routes** natural-language multi-clause questions (1/32 complex); the golden set must carry enough of them for the metrics slice to measure that path, not just single-section lookups.
- **Report-backed floor (asserted):** **≥ 60%** of answerable items are report-backed (`provenance.report !== 'enacted-text'`). The `enacted-text` fallback (for a citation we can attest from the corpus but couldn't tie to a fetched report) is allowed but **bounded** — D12's value is regulator-authored ground truth, so a set that drifts mostly to enacted-text-only is a different, weaker dataset. The exact realized split (`report-backed: N / enacted-text-only: M`) is printed in `evals/golden/README.md` and asserted in validation, so the regulator-authored share is a tracked number, not an aspiration.

These caps are sized for the ~28–30 answerable target; if the target moves the fractions hold, the absolute counts scale.

## Mining workflow (`src/evals/mine-reports.ts` + `eval:mine`)

A node-only helper, following the `index-corpus.ts` CLI pattern (`import.meta.url` guard). Resilient, log-and-skip — authoring the items is the human-judgment step, the CLI just makes the source material reproducible:

1. Read the candidate report URLs from `sources.json` (committed with `url` + `title` authored; `sha256` filled in by the miner after fetch).
2. `curl -sSL` each PDF to `evals/golden/sources/<id>.pdf` (gitignored); record `sha256`.
3. `gs -q -sDEVICE=txtwrite -o <id>.txt <id>.pdf` → plain text (gitignored).
4. `grep`-surface the claims-handling findings (lines citing `790.03(h)` / `2695.`), printing them for the author to turn into `GoldenItem`s.
5. A 404 / non-PDF / extraction failure is logged and skipped (not fatal); a report whose findings are all out-of-corpus is noted and dropped.

The CLI does **not** auto-generate `golden.json` — it surfaces source findings; the items are authored against them + the enacted text. (Auto-generating golden answers from an LLM read of a PDF is exactly the paraphrase path the discipline forbids.)

## Validation — self-consistency (automated) vs. fidelity (deferred human audit)

The harness checks **self-consistency, never fidelity** (the corpus-acquisition rule). `golden.validate.test.ts` runs under `pnpm test` / CI, **no DB** (reads the committed `corpus/ca/structured/*.json` citation tree). The coverage bar is "the cited section exists in the enacted corpus"; chunk-level retrievability at an exact granularity is a retrieval-diagnostic for a later slice, not this gate.

1. **Zod parse** — `golden.json` ⊨ `GoldenSetFile<GoldenItem>`, `no-answer.json` ⊨ `GoldenSetFile<NoAnswerItem>`.
2. **Corpus-coverage** — every `requiredCitations` entry of every answerable item resolves to a `citation` present in the committed structured tree (collected into a `Set<string>`). The key groundedness gate; catches a citation that drifted from the enacted format or names a section we never ingested.
3. **`expectedFacts[].citation ⊆ requiredCitations`** for each item.
4. **No-answer items carry no `requiredCitations`** and (where the topic is nominally CA-insurance) the named section is confirmed **absent** from the structured tree.
5. **Unique ids** within and across both files; **no `question` text** appears in both sets.
6. **`regressionOf` ids exist** in `evals/error-analysis/traces.ndjson` (referential integrity to the seeds).
7. **Provenance integrity** — every `provenance.report` (when not `'enacted-text'`) is an id in `sources.json`.
8. **Coverage policy** — the structurally-checkable caps from the Coverage-policy section: section-spread ≤ ⅓ per top-level section, the five core-spine sections each present, multi-section ≥ 6, and report-backed ≥ 60%. A failure here means the set drifted off its coverage contract (e.g. over-concentrated on §2695.7, or quietly slid to mostly enacted-text-only) and is caught before commit.

**Fidelity** — that `referenceAnswer` / `expectedFacts` values match the enacted text and that findings aren't fabricated — is the deferred human audit (`humanAudited: false` until done), documented in `evals/golden/README.md`. The automated suite cannot and does not assert it.

## Data flow

```text
candidate report URLs (sources.json seed)
   │  pnpm run eval:mine   (src/evals/mine-reports.ts)
   │    curl PDF → evals/golden/sources/<id>.pdf  (gitignored; sha256 recorded)
   │    gs -sDEVICE=txtwrite → <id>.txt           (gitignored)
   │    grep findings citing 790.03(h) / 2695.    → printed for authoring
   ▼
AUTHORING (this session): each finding → GoldenItem grounded in corpus/ca/structured/*.json
   │  + the 5 dedup'd regression seeds (regressionOf) + the no-answer set from the refusal traces
   ▼
evals/golden/{golden.json, no-answer.json, sources.json}   ← committed; oxfmt-gated; curatedBy:'agent', humanAudited:false
   │  pnpm run validate:golden  (golden.validate.test.ts)   ← self-consistency, CI-safe, no DB
   ▼
README roadmap box  +  CLAUDE.md status line  +  feeds the NEXT slice (faithfulness/citation-span scorers)
```

## Project-doc updates

- **README** — check the roadmap box `[x] Golden Q&A set + adversarial no-answer set`; one line in the local-dev section noting `evals/golden/` + `pnpm run validate:golden` / `eval:mine`.
- **CLAUDE.md** — status-line touch: M3's second slice landed; `src/evals` now carries the golden-set schema/loaders/miner; `evals/golden/` exists (data); add `eval:mine` + `validate:golden` to the commands list.
- **DECISIONS.md D5** — a short dated note that the golden set + no-answer set are DOI-mined / reg-text-grounded, agent-curated pending human audit, and that the per-deadline `expectedFacts` encode the Cluster-C trap. (No new decision — this is D5 being executed.)

## Testing

- **`golden.validate.test.ts`** — the eight self-consistency + coverage-policy checks above over the committed JSON; no creds, no DB; runs in `pnpm check`. This is the artifact's CI guard, like `validate:corpus` / `validate:chunks`.
- **`schema.test.ts`** (extend) — round-trip each new Zod schema and assert a malformed item (fact citation not in `requiredCitations`; no-answer item with a citation; answerable item with empty `requiredCitations`) is rejected.
- **`mine-reports`** is a developer tool exercised by the manual mining run, not unit-tested against the network — its output (`sources.json` + the authored items) is the evidence, and its fetch/extract steps are deterministic shell tools.

## Alternatives rejected

- **Promote the bootstrap pool as-is, no DOI mining (the reg-text-only path).** Rejected by the user: it loses the regulator-authored citation authority that is the README's whole corpus claim. The bootstrap pool's `targetCitations` are a labeling reference, not regulator-attested ground truth.
- **Promptfoo-native YAML now.** Rejected: couples the dataset to an assertion schema two slices early; breaks the shipped JSON+Zod convention.
- **Drive the APEX search portal with a headless browser to bulk-download reports.** Rejected as unnecessary: enough reports are directly curl-able by stable URL to source ~28–30 distinct findings, and the stateful portal is fragile to automate.
- **WebFetch / LLM read of the PDFs to auto-author answers.** Rejected: paraphrases the source (fidelity violation) and would auto-generate the ground truth, defeating the point of a human-auditable golden set.
- **Stamp `curatedBy: 'human'`.** Rejected as dishonest given the "agent attests, human audits later" workflow; `curatedBy: 'agent'` + `humanAudited: false` records the real provenance.
- **One combined file with an `expectedBehavior` discriminant only.** Rejected: the discipline scores the refuse set separately; two files keep the sets physically separable while sharing the schema module.
- **A hand-assigned `difficulty: easy | medium | hard` field.** Rejected as YAGNI + redundant: no consumer exists in this slice or the next, and difficulty is **derivable** from structural fields already captured — `category` (single vs multi-section), `requiredCitations.length`, and whether the citations span both CIC and CCR. The error-analysis already showed retrieval is bimodal along exactly the `category` axis, so `category` _is_ the difficulty split that the data exhibits. A subjective, un-attested `difficulty` enum would also sit awkwardly in a dataset whose point is attested ground truth. If a finer axis is ever needed, a derived `difficulty()` helper over the existing fields gives it with **no re-authoring** — which is the reviewer's actual concern (re-authoring), and it's already avoided.
- **Splitting `requiredCitations` into `required` vs `supporting` now.** Deferred, not adopted: the split only has meaning once the citation-span scorer's matching policy exists (does citing an ancestor section satisfy a required descendant?). Designing two fields before that policy is speculative; recorded as an open question for the scorer slice instead.

## Open questions / risks

- **Directly-fetchable claims-handling reports may be sparser than rating/underwriting ones.** Mitigation: the no-answer set needs no reports; for the answerable set, web-discovery + third-party legal-blog mirrors broaden the pool, and any item that can't be tied to a fetched report falls back to `provenance.report: 'enacted-text'` with the regulator citation still attested by the corpus-coverage check. The README records honestly how many items are report-anchored vs reg-text-grounded.
- **Bootstrap-pool `targetCitations` may not perfectly match the enacted structure** (e.g. the DOI-inquiry response sits at `§2695.5(a)`, 21 days, while the pool mapped a DOI question to `§2695.5(e)(2)`). This is exactly what corpus-coverage + the human audit catch; citation values are re-verified against the structured text during authoring, not copied from the pool.
- **`humanAudited` stays `false` at slice close.** This is acknowledged scope, not a gap: the audit is the explicit deferred step. The next slice's scorers run against the set regardless; a later audit only raises confidence.
- **Small corpus / single state.** Cross-state confusion items can't be answerable until NY is added (D12 deferred); the no-answer set captures the other-state case (`na-ny-reg-64`) instead.
- **Citation granularity is unresolved and handed to the scorer slice.** `requiredCitations` carries both "which section should surface" (retrieval-truth) and "which section must be cited" (citation-truth). When the citation-span scorer is designed, it must decide whether citing an **ancestor** (`§2695.5(e)`) or a **statutory sibling** (`§790.03(h)`) satisfies a `requiredCitations` entry for a **descendant** (`§2695.5(e)(1)`) — i.e. exact-match vs ancestor-acceptable. A substantively-correct answer citing a parent section should not be scored as a citation miss by accident. This slice deliberately does **not** prejudge that policy (no scorer exists); it records the question so the field can split into `required` vs `supporting` there if the policy needs it. Authoring mitigates the risk in the meantime: `requiredCitations` names the **most specific controlling subsection**, and an item whose answer legitimately rests on several sections lists them all.

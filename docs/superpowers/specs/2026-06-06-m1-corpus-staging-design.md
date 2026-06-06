# Design — M1 corpus slice: staging CA claims-handling law as structured, citation-tagged source

**Status:** approved (brainstorming) — pending implementation plan
**Date:** 2026-06-06
**Milestone:** M1 (Retrieval backend), first slice
**Related decisions:** D5 (error-analysis-first evals), D8 (single package + domain folders + import-boundary rule), D12 (CA corpus), D13 (section-aware chunking strategy + full citation metadata + cross-references-as-text)

## Goal

Acquire and structure California's enacted claims-handling law as clean, public-domain, **section-tagged source text** staged in the repo, carrying section-level citation metadata through to the (later) ingestion slice. This is the literal input to the ingestion pipeline and the ground truth the eval harness's citation-span checks (D5) will verify against.

Corpus (per D12):

- **Statute:** California Insurance Code **§790.03** (all subdivisions a–h; **(h)** enumerates the unfair claims-settlement practices).
- **Regulations:** Fair Claims Settlement Practices Regulations, **10 CCR §2695.1–§2695.14**.

The DOI market-conduct exam trail (the golden-set source) is **M3**, not this slice.

## Scope boundary

This slice produces a **citation tree** — a faithful structured representation of the law where each section is parsed into its nested subsection hierarchy, every node carrying its full citation path, verbatim text, inline cross-references, and source provenance. It stops **before** any chunking.

Section-aware splitting, the contextual prefix, and the deferred chunk size/overlap tuning (D13/D5) belong to the **ingestion** slice, not here. Keeping that line clean keeps deferred tuning out of the corpus artifact.

## Approach: deterministic structural parser

The parser recognizes the sources' subsection markers (`(a)`, `(1)`, `(A)`, section headings) and builds the tree by rule — no LLM. Reproducible, auditable line-by-line, and backstopped by the round-trip fidelity check.

Alternatives rejected:

- **LLM-assisted structuring + deterministic verify** — nondeterministic, and the round-trip check guards _text_ but not _hierarchy nesting_. Too risky for the ground-truth layer.
- **Legal-XML import (Akoma Ntoso/USLM)** — CA leginfo/CCR don't publish clean legal-XML for these sections; not worth an importer for ~15 sections.

## Acquisition & provenance

Fetch the official public-domain text **once** during this slice, commit a cleaned raw snapshot per section as the provenance anchor, then run the deterministic parser to produce the structured JSON. The runtime/Worker path never touches these files; re-running the parser is reproducible; the committed snapshot enables round-trip verification.

Sources (official, public-domain enacted text under the edicts-of-government doctrine — see `docs/corpus.md`):

- **Insurance Code §790.03** — California Legislative Information (leginfo.legislature.ca.gov).
- **10 CCR §2695.x** — California Code of Regulations, Title 10.

Licensing guardrail: take only the **enacted text**. Do not copy a commercial host's editorial annotations or HTML wrapper. Record source URL + retrieval date + a licensing note in `SOURCES.md`. (Never use the © NAIC Model Laws compilation.)

## Data flow

```text
official sources (leginfo Ins. Code · CA CCR Title 10)
   │  one-time manual fetch during this slice; provenance recorded
   ▼
corpus/ca/raw/*.txt + SOURCES.md          ← committed provenance anchor = source of truth
   │  deterministic parser  (src/ingest/parse-corpus.ts)
   ▼
corpus/ca/structured/*.json               ← citation-tree per section = committed artifact
   │  validated against
   ▼
src/shared/corpus-schema.ts  (Zod)        ← public contract that ingestion imports
   │
   ▼
pnpm run validate:corpus                  ← coverage + schema + round-trip + citation checks (CI-ready)
```

## Citation-tree schema (`src/shared/corpus-schema.ts`)

A recursive `CorpusNode`. Every node may hold its **own direct text and children** — legal "chapeau" (lead-in) text lives at a parent level above its enumerated children (e.g. §790.03(h) reads "…any of the following unfair claims settlement practices:" then lists (1)–(n)), so a leaf is meaningless without its parent's lead-in.

`CorpusNode`:

| Field      | Type              | Meaning                                                                                                                                                                                                |
| ---------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `label`    | string            | local marker — `"§ 790.03"`, `"(h)"`, `"(1)"`, `"(A)"`                                                                                                                                                 |
| `heading`  | string (optional) | caption when present (regs have them, e.g. §2695.7 "Standards for Prompt, Fair and Equitable Settlements")                                                                                             |
| `path`     | object            | structured citation path — `{ jurisdiction: "CA", instrument: "Ins. Code" \| "10 CCR", section: string, subsectionPath: string[] }` (the D13 metadata threading through ingest→retrieve→generate→eval) |
| `citation` | string            | canonical string **rendered from `path`** by a single formatter — `"Cal. Ins. Code § 790.03(h)(1)"` / `"10 CCR § 2695.7(b)(1)"`                                                                        |
| `text`     | string            | **verbatim** direct text of this node, excluding children's text (may be empty for purely structural nodes)                                                                                            |
| `children` | `CorpusNode[]`    | ordered child nodes                                                                                                                                                                                    |

Per-file wrapper: `{ source: { url, retrievedDate, instrument, sectionLabel, sourceDocVersion }, root: CorpusNode }`.

Hierarchy-vocabulary normalization: the statute nests _subdivision (h) → paragraph (1) → subparagraph (A)_; the regulation nests _subsection (a) → (1) → (A)_. The schema does **not** hardcode level names — it stores a generic `label` + ordered `subsectionPath`, so one recursive shape fits both. The human-readable `citation` is rendered from `path` by a single centralized formatter, so every citation string compared by later citation-span checks is produced one way.

Cross-references: kept **inline in `text` verbatim** (D13 — resolving "as defined in Section 2695.2" is the agentic loop's job, not the parser's). An extracted cross-reference list is explicitly deferred.

## Repo layout

```text
corpus/ca/
  raw/         ins-code-790.03.txt · 10-ccr-2695.01.txt … 10-ccr-2695.14.txt · SOURCES.md
  structured/  ins-code-790.03.json · 10-ccr-2695.01.json … · manifest.json
src/
  shared/   corpus-schema.ts (Zod schema + types + citation formatter) · index.ts   ← first src/shared files
  ingest/   parse-corpus.ts · validate-corpus.ts · index.ts                          ← first src/ingest files
```

`corpus/` is a **top-level** directory, outside `src/`, so the corpus data is never pulled into the Worker bundle (it is a Node-side ingest input that later becomes Postgres rows).

This slice lands the **first two D8 domain folders** (`src/shared`, `src/ingest`), so it also establishes:

- their public `index.ts` surfaces (modules import the public index, not internals), and
- the **import-boundary lint rule** (`no-restricted-imports`, or dependency-cruiser) that CLAUDE.md mandates "as M1 begins."

Tooling addition: **`tsx`** as an exact-pinned devDependency (per D9's no-`^`/no-`latest` rule) to run the TS scripts, wired as `pnpm run parse:corpus` and `pnpm run validate:corpus`.

## Validation harness = the "done" bar

`pnpm run validate:corpus` (the same logic also surfaced as Vitest tests, so `pnpm test` covers it; CI-gate wiring is M3 but the script is CI-ready now):

1. **Coverage** — every section listed in `manifest.json` has both a `raw/` and a `structured/` file; none missing, none extra.
2. **Schema** — every structured JSON validates against the Zod schema.
3. **Round-trip fidelity** _(load-bearing)_ — a deterministic serializer walks the tree in document order and re-emits each node's `label`, `heading`, and `text` (markers and captions are stored in `label`/`heading`, not `text`, so a pure `text` concatenation would miss them); the reconstruction must equal the cleaned raw snapshot exactly, modulo **one documented, symmetric** whitespace/line-ending normalization applied identically to both sides. This guarantees no character of the legal text — body, marker, or caption — was silently dropped or mutated, so downstream citation-span checks stand on solid ground.
4. **Citation well-formedness** — every node's `citation` renders deterministically from `path`, is unique within a document, and round-trips (`citation → path → citation`). Every leaf is addressable.

Error handling: the parser fails **loudly** — an unrecognized subsection marker throws with the section + offending line rather than silently skipping text ("refuse rather than guess," applied to tooling).

## Acceptance criteria (done = all green)

- §790.03 (a–h) and §2695.1–§2695.14 present in `corpus/ca/raw/` + `corpus/ca/structured/`; provenance recorded in `SOURCES.md`.
- `pnpm run validate:corpus` green (coverage + schema + round-trip + citation well-formedness).
- `pnpm test` includes the corpus tests and is green.
- `src/shared` and `src/ingest` exist with public `index.ts` and the import-boundary lint rule active; `pnpm run lint` and `pnpm run typecheck` green.
- `pnpm run build` green and corpus data is **not** in the Worker bundle.

## Corpus currency & updates

An **automated legal-update pipeline** (monitoring leginfo/CCR for amendments, diffing, scheduled re-ingest) is **out of scope** for the prototype — deliberately deferred, like the online-eval tier. These sections change slowly (amendments on the order of years), and a reference-grounding prototype doesn't need continuous currency to prove its thesis.

The design is nonetheless **update-ready by construction**, so a refresh is a re-run of the same deterministic pipeline rather than bespoke work:

- **Provenance is the staleness hook.** Every document carries `source.url`, `retrievedDate`, and `sourceDocVersion`; `manifest.json` carries a corpus-level `asOf` date + version. This is what an M2 answer card surfaces as an "as of {date}" stamp so a reviewer knows which vintage of the law grounds an answer.
- **Refreshes are reviewable.** Because raw snapshots are committed, a legal amendment appears as a clean **git diff on the raw file** — the changed statutory text is visible before anything re-derives.
- **Refreshes are safe.** The round-trip fidelity check guarantees re-parsing updated text can't silently corrupt the tree.

**Manual refresh procedure:** re-fetch official text → overwrite `corpus/ca/raw/*.txt` (review the diff) → bump `sourceDocVersion` / `retrievedDate` / manifest `asOf` → `pnpm run parse:corpus` → `pnpm run validate:corpus` → (later slices) re-run ingestion to re-chunk / embed / index. Re-ingest uses the same embedding model, so it carries no D11 "re-embed = rewrite" penalty — it is an ordinary pipeline re-run.

## Out of scope (deferred, not omitted)

Chunking (size/overlap — D13/D5) · contextual-prefix generation · embedding · BM25 / Postgres FTS indexing · Postgres / pgvector / Hyperdrive · the golden set & DOI exam reports (M3) · cross-reference _resolution_ (D3 agentic loop) · an extracted cross-reference convenience list · New York (D12 deferred second state).

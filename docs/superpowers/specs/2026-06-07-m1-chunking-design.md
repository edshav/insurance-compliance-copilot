# Design — M1 chunking slice: citation trees → retrieval chunks (contextual chunking)

**Status:** approved (brainstorming) — pending implementation plan
**Date:** 2026-06-07
**Milestone:** M1 (Retrieval backend), second slice (follows the corpus-staging slice)
**Related decisions:** D3 (contextual chunking is the locked, retrofit-is-a-rewrite element), D5 (error-analysis-first: chunk size/overlap/packing are tuned from real traces, not guessed), D8 (single package + domain folders + import-boundary rule), D12 (CA corpus), D13 (section-boundary-aware splitting + contextual prefix + full citation metadata + cross-references-as-text)

## Where this sits

The corpus-staging slice (merged, PR #1) staged California's claims-handling law — Cal. Ins. Code §790.03 + 10 CCR §2695.1–.14 — as validated, round-trip-checked **citation trees** in `corpus/ca/structured/*.json`. Each node carries `{ label, heading, path, citation, text, children }` with full section-level metadata.

That slice explicitly stopped **before** any chunking, punting "section-aware splitting, the contextual prefix, and the deferred chunk size/overlap tuning (D13/D5)" to **this** slice. This is that slice.

## Goal

Transform the staged citation trees into **retrieval chunks**: semantically-complete, citation-tagged units, each carrying a D13 **contextual prefix** (the section's self-locating header) and the ancestor lead-in text a leaf needs to stand alone. Stage them as a committed, validated artifact in `corpus/ca/chunks/` that the later **indexing** slice will embed (dense) and lexically index (BM25/FTS).

This slice implements D13's chunking **strategy**. It deliberately does **not** set the numeric tuning (chunk size, overlap, packing threshold) — D5's error-analysis-first rule requires those be set from real retrieval failures, which need a running pipeline that does not exist yet.

## Scope boundary

**In scope:**

- Leaf-anchored chunk derivation from the citation tree (one chunk per leaf subsection).
- Ancestor **chapeau** (lead-in) assembly — the lead-in text of ancestor nodes folded into each descendant chunk, with per-segment citation provenance.
- D13 **contextual prefix** rendering (the self-locating header prepended for embedding).
- Full citation metadata on every chunk; one deterministic formatter renders every citation/prefix.
- A `Chunk` / `ChunkDocument` / `ChunkManifest` Zod schema in `src/shared`.
- A `chunk:corpus` CLI (tsx) that materializes the committed artifact.
- A `validate:chunks` harness (also a Vitest suite, CI-ready) that is the slice's "done" bar.

**Out of scope (deferred, not omitted):** packing threshold / chunk size / overlap tuning (D13/D5) · embedding · BM25 / Postgres FTS indexing · Postgres / pgvector / Hyperdrive · cross-reference _resolution_ (the D3 agentic loop's job) · the agentic retrieval loop · answer generation + refuse guard · the DOI exam golden set (M3) · New York (D12 deferred second state).

## Approach: deterministic, leaf-anchored chunker

A pure function `chunkDocument(doc) → ChunkDocument` walks the citation tree and emits **one chunk per leaf node** (a subsection with no children). Reproducible, auditable line-by-line, and backstopped by the validation harness — the same character as the corpus-staging parser.

**A non-leaf node never gets a standalone chunk.** Its direct text is _lead-in_ (chapeau) that a child needs to be meaningful — e.g. 10 CCR §2695.5(e) reads _"Upon receiving notice of claim, every insurer shall immediately… do the following:"_ and only then lists (e)(1)–(3); Cal. Ins. Code §790.03(h) reads _"…any of the following unfair claims settlement practices:"_ then lists (1)–(16). So a non-leaf's text is **folded down** into each descendant chunk as an ancestor chapeau segment, never dropped and never chunked on its own. The corpus-staging design flagged exactly this: "a leaf is meaningless without its parent's lead-in."

### Granularity choice (within D13's latitude)

D13's strategy is "prefer subsection atoms; pack small adjacent subsections up to a target size; split oversized subsections" — and it explicitly defers the **packing threshold, target size, and overlap** to D5 error-analysis. This slice therefore ships **leaf-atoms** — equivalently, packing with the threshold at its safe initial default (no-pack). Rationale:

- Implementing packing now would require **guessing a target D5 forbids us to guess** (D5: "never borrowed from a non-legal benchmark… set from error-analysis on the CA corpus").
- Re-chunking is a **cheap re-run, not a rewrite** — the corpus-staging design established that re-ingesting with the _same embedding model_ carries no D11 "re-embed = rewrite" penalty. So adding packing later (when D5 calls for it) is low-risk.
- Leaf-atoms + chapeau + contextual prefix already satisfy D3's load-bearing element (**contextual chunking**) — the part whose retrofit _would_ be a rewrite. Packing is a D13 optimization layered on top.

The chunk schema is **packing-ready by construction** (see `segments` below): a leaf-atom chunk already spans multiple citations (chapeau ancestors + the anchor leaf), so when packing arrives it simply appends more segments — the output contract does not change.

### Alternatives rejected

- **Packing implemented now (threshold defaulted off)** — writes a packing algorithm and tests against a target we are explicitly forbidden to guess (D5); deferring costs nothing because re-chunking is a cheap re-run.
- **Pure function + tests, no committed artifact** — lighter, but loses the auditable, CI-gated "done bar" artifact this project values (and that corpus-staging established). A reproducibility check (below) removes the "two sources of truth" objection to committing.

## The chunk model (`src/shared/chunk-schema.ts`)

One chunk per leaf. The anchor is the leaf's most-specific citation — what a generated answer cites.

| Field            | Type                                                                     | Meaning                                                                                                                                             |
| ---------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`             | string                                                                   | deterministic slug of the anchor path — e.g. `10ccr-2695.5-e-2`, `inscode-790.03-h-1`. Globally unique; validator-enforced.                         |
| `anchor`         | `{ path: CitationPath, citation: string }`                               | the leaf's structured path + canonical citation (the most-specific citation; what answers cite).                                                    |
| `heading`        | string (optional)                                                        | the owning section's heading, when present.                                                                                                         |
| `contextPrefix`  | string                                                                   | D13 self-locating header, rendered deterministically — `"10 CCR § 2695.5 — Duties Upon Receipt of Communications; subsection (e)(2):"`.             |
| `segments`       | `Array<{ citation: string; role: 'chapeau' \| 'anchor'; text: string }>` | ordered provenance: each ancestor's non-empty lead-in (role `chapeau`) in document order, then the leaf's own text (role `anchor`). All verbatim.   |
| `text`           | string                                                                   | the verbatim citable body = `segments[].text` joined by `"\n"`.                                                                                     |
| `embeddingInput` | string                                                                   | the exact string the indexing slice will embed = `contextPrefix + "\n" + text`. Stored so D3's contextual chunking is concretely visible/auditable. |
| `charCount`      | number                                                                   | tokenizer-independent size metric (`text.length`). A real `approxTokens` metric is deferred with the embedding-model choice (D5/D11).               |
| `source`         | `{ url, retrievedDate, instrument, sourceDocVersion }`                   | provenance, carried through from the `CorpusDocument`.                                                                                              |

Per-file wrapper: `ChunkDocument { source, chunks: Chunk[] }` — one file per section, parity with `structured/`.

Corpus-level `manifest.json`: `ChunkManifest { corpus: "ca", asOf, version, params, sections: [{ file, instrument, section, chunkCount }] }`. **`params`** records the D13 knobs in effect — `{ strategy: "leaf-atom", packingThreshold: 0, contextPrefixFormat: "v1" }` — so a future D5 tuning change is a visible, reviewable git diff.

`segments` is the load-bearing design move. It (1) lets citation-span checking (D5) know exactly which verbatim spans, from which citations, a chunk contains; and (2) makes the chunk packing-ready — packing appends segments rather than reshaping the type.

## Contextual prefix & chapeau assembly

- **Contextual prefix (D13)** — rendered by a single deterministic formatter (mirroring the corpus-staging "one place renders every citation" discipline; it reuses `formatCitation` from `src/shared` for the citation portion). Format: `{section citation} — {heading}; subsection {(a)(1)…}:`.
  - Heading clause (`— {heading}`) omitted when the section has none (the statute subdivisions of §790.03 have no per-section caption in our staged text).
  - Subsection clause (`; subsection (…):`) omitted when the anchor _is_ the section root (a flat section whose root has text and no children — the root is then itself the only leaf).
- **Chapeau assembly** — walk root → leaf; for each ancestor with non-empty `text`, append a `chapeau` segment in document order; finally append the leaf's `text` as the `anchor` segment. Every segment's text is copied verbatim from the `structured/` node — the chunker invents and mutates nothing.

**Chapeau depth.** The full ancestor chain is included (e.g. §790.03's root lead-in folds into every descendant). This is semantically correct — each chunk carries every lead-in that governs the leaf — at the cost of repeating short lead-ins across sibling chunks (good for retrieval redundancy). If a chapeau chain ever proves too long for an embedding window, capping chapeau depth is a D5 tuning concern, deferred; it does not change the schema.

## Data flow

```text
corpus/ca/structured/*.json   (citation trees — the committed source of truth)
   │  deterministic chunker  (src/ingest/chunk-corpus.ts → chunkDocument)
   ▼
corpus/ca/chunks/*.json + manifest.json     ← retrieval chunks = committed artifact
   │  validated against
   ▼
src/shared/chunk-schema.ts  (Zod)           ← public contract the indexing slice imports
   │
   ▼
pnpm run validate:chunks                     ← reproducibility + schema + span-fidelity + leaf-coverage + citation/prefix invariants (CI-ready)
```

## Validation harness = the "done" bar (`validateChunks(dir)`)

Mirrors `validateCorpus`; fails loudly with the section + reason. Surfaced both as `pnpm run validate:chunks` and as a Vitest suite so `pnpm test` covers it (CI-gate wiring is M3, but the script is CI-ready now).

1. **Reproducibility + coverage** _(load-bearing)_ — for every section, the committed `chunks/<file>.json` equals `chunkDocument(structured doc)` exactly (order-insensitive stable-stringify, as `validateCorpus` does). Every `structured/` section has a chunk file; no unexpected files in `chunks/`. This guarantees the committed artifact is a faithful, regenerable function of `structured/` — there is no second source of truth.
2. **Schema** — every chunk file validates against `chunkDocumentSchema`; `manifest.json` against `chunkManifestSchema`.
3. **Span fidelity** _(load-bearing)_ — every `segment.text` is present **verbatim** in the corresponding `structured/` node's `text` (chunking dropped/mutated nothing), and **every leaf in `structured/` is the anchor of exactly one chunk** (none dropped, none duplicated). The chunk analogue of corpus-staging's round-trip fidelity check.
4. **Citation & prefix invariants** — for every chunk: `anchor.citation === formatCitation(anchor.path)` and round-trips through `parseCitation`; `id`s and `anchor.citation`s are unique within the corpus; `embeddingInput === contextPrefix + "\n" + text`; `contextPrefix` re-renders deterministically from `anchor.path` + `heading`; and each chunk's `section`/`instrument` match its manifest entry.

**Error handling:** the chunker fails **loudly** — an empty-text leaf, a citation that does not round-trip, or a structural anomaly throws with the offending citation, rather than emitting a degenerate chunk. "Refuse rather than guess," applied to tooling.

## Repo layout

```text
corpus/ca/
  structured/  (existing — input)
  chunks/      10-ccr-2695.1.json … 10-ccr-2695.14.json · ins-code-790.03.json · manifest.json   ← new committed artifact
src/
  shared/   chunk-schema.ts (Zod schema + types)  ·  index.ts (re-export)
  ingest/   contextual-prefix.ts · chunk.ts (chunkDocument) · chunk-corpus.ts (CLI) · validate-chunks.ts · index.ts (re-export)
            + unit tests + chunks.validate.test.ts (real-corpus suite)
```

`corpus/` stays a **top-level** directory, outside `src/`, so chunk data is never pulled into the Worker bundle (it is a Node-side ingest input that later becomes Postgres rows).

This slice adds to the two D8 domain folders the corpus-staging slice established (`src/shared`, `src/ingest`) — extending their public `index.ts` surfaces; the import-boundary lint rule already active continues to apply (modules import `#/shared` / `#/ingest`, not internals).

Tooling: no new dependencies — `zod`, `tsx`, and `vitest` are already pinned. Two new scripts:

```json
"chunk:corpus":    "tsx src/ingest/chunk-corpus.ts",
"validate:chunks": "vitest run src/ingest/chunks.validate.test.ts",
```

## Acceptance criteria (done = all green)

- `corpus/ca/chunks/*.json` + `manifest.json` present — one chunk file per `structured/` section — and regenerate deterministically via `pnpm run chunk:corpus`.
- `pnpm run validate:chunks` green (reproducibility + schema + span-fidelity + leaf-coverage + citation/prefix invariants).
- `pnpm test` includes the chunk unit tests + the real-corpus chunk suite and is green.
- `src/shared` + `src/ingest` public surfaces export the new chunk API; `pnpm run lint` (incl. the import-boundary rule) and `pnpm run typecheck` are green.
- `pnpm run build` green and chunk data is **not** in the Worker bundle.

## Corpus currency & updates

The chunk artifact is a pure function of `structured/`, so a corpus refresh flows through unchanged: re-fetch official text → re-run `parse:corpus` → re-run `chunk:corpus` → `validate:corpus` + `validate:chunks`. The manifest's `asOf`/`version` and per-chunk `source.sourceDocVersion` carry the staleness hook an M2 answer card surfaces as "as of {date}". Because chunks are committed, a tuning change (D5) or a legal amendment appears as a reviewable git diff on `chunks/`.

## Out of scope (deferred, not omitted)

Packing threshold / chunk size / overlap (D13/D5) · contextual-prefix _tuning_ beyond the v1 format · embedding · BM25 / Postgres FTS indexing · Postgres / pgvector / Hyperdrive · the agentic retrieval loop and query-complexity gate (D3) · answer generation + refuse-if-unsupported guard · cross-reference _resolution_ (D3 loop) · the DOI exam golden set (M3) · New York (D12 deferred second state).

# Design — M1 chunking slice: citation trees → retrieval chunks (contextual chunking)

**Status:** approved (brainstorming) — pending implementation plan
**Date:** 2026-06-07
**Milestone:** M1 (Retrieval backend), second slice (follows the corpus-staging slice)
**Related decisions:** D3 (contextual chunking is locked; adding it later would be a rewrite), D5 (set chunk size/overlap/packing from real traces, not guesses), D8 (one package + domain folders + import-boundary rule), D12 (the CA corpus), D13 (split on section boundaries + contextual prefix + full citation metadata + keep cross-references as text)

## Where this sits

The corpus-staging slice (merged in PR #1) turned California's claims-handling law into structured data. It covers Cal. Ins. Code §790.03 and 10 CCR §2695.1–.14. The text is stored as **citation trees** in `corpus/ca/structured/*.json`. Each node holds `{ label, heading, path, citation, text, children }` with full section-level metadata. The trees are validated and round-trip-checked.

That slice stopped **before** chunking on purpose. It left "section-aware splitting, the contextual prefix, and chunk size/overlap tuning (D13/D5)" for the next slice. This document is that next slice.

## Goal

Turn the citation trees into **retrieval chunks**. A chunk is a small, self-contained, citation-tagged unit of text. Each chunk carries two things:

- a D13 **contextual prefix** — a short header that names which section the text comes from, and
- the **lead-in text** from parent nodes that the leaf needs to make sense on its own.

We store the chunks as a committed, validated artifact in `corpus/ca/chunks/`. The later **indexing** slice will embed them (dense vectors) and index them for keyword search (BM25/FTS).

This slice builds D13's chunking **strategy**. It does **not** set the tuning numbers (chunk size, overlap, packing threshold). D5 says we must set those from real retrieval failures, and there is no running pipeline yet. So we leave them for D5.

## Scope boundary

**In scope:**

- Build one chunk per leaf subsection from the citation tree.
- Fold each parent's lead-in text (the **chapeau** — the sentence that introduces a list) into every chunk below it, and keep a citation for each piece of text.
- Render the D13 **contextual prefix** (the section header) for each chunk.
- Put full citation metadata on every chunk. Use one function to render every citation and prefix.
- Add a `Chunk` / `ChunkDocument` / `ChunkManifest` Zod schema in `src/shared`.
- Add a `chunk:corpus` CLI (run with tsx) that writes the committed artifact.
- Add a `validate:chunks` harness (also a Vitest suite, CI-ready). This is the slice's "done" bar.

**Out of scope (deferred, not dropped):** packing threshold / chunk size / overlap tuning (D13/D5) · embedding · BM25 / Postgres FTS indexing · Postgres / pgvector / Hyperdrive · cross-reference _resolution_ (the D3 agentic loop does this) · the agentic retrieval loop · answer generation + refuse guard · the DOI exam golden set (M3) · New York (the D12 deferred second state).

## Approach: a deterministic, leaf-anchored chunker

A pure function `chunkDocument(doc) → ChunkDocument` walks the citation tree. It makes **one chunk for each leaf node** (a subsection with no children). The function is reproducible and easy to audit, and the validation harness checks its output. This matches the style of the corpus-staging parser.

**A non-leaf node never becomes its own chunk.** Its text is a _lead-in_ (the chapeau): the sentence that introduces a list, which a child needs to make sense. For example:

- 10 CCR §2695.5(e) says _"Upon receiving notice of claim, every insurer shall immediately… do the following:"_ and then lists (e)(1)–(3).
- Cal. Ins. Code §790.03(h) says _"…any of the following unfair claims settlement practices:"_ and then lists (1)–(16).

So we **copy a non-leaf's text down** into each chunk below it, as a chapeau segment. We never drop it, and we never give it its own chunk. The corpus-staging design warned about this: "a leaf is meaningless without its parent's lead-in."

### Granularity choice (within what D13 allows)

D13's strategy is: "prefer subsection atoms; pack small adjacent subsections up to a target size; split oversized subsections." D13 leaves the **packing threshold, target size, and overlap** for D5. So this slice ships **leaf-atoms** — one chunk per leaf. This is the same as packing with the threshold turned off. Reasons:

- Packing now would mean **guessing a number that D5 says we must not guess** (D5: set it "from error-analysis on the CA corpus," never from a non-legal benchmark).
- Re-chunking is a **cheap re-run, not a rewrite.** The corpus-staging design showed that re-ingesting with the _same embedding model_ has no D11 "re-embed = rewrite" cost. So we can add packing later, when D5 asks for it, at low risk.
- Leaf-atoms + chapeau + contextual prefix already give us D3's key element, **contextual chunking** — the part that _would_ be a rewrite to add later. Packing sits on top of that.

The chunk schema is **ready for packing from the start** (see `segments` below). A leaf-atom chunk already covers more than one citation (the chapeau parents plus the leaf). When we add packing, we just append more segments. The output shape does not change.

### Alternatives we rejected

- **Add packing now, with the threshold off.** This writes packing code and tests it against a target we are not allowed to guess (D5). Deferring it costs nothing, because re-chunking is a cheap re-run.
- **A pure function with tests, but no committed artifact.** This is lighter, but we lose the auditable, CI-checked "done bar" artifact. This project values that artifact, and corpus-staging set the example. The reproducibility check below removes the worry about having "two sources of truth."

## The chunk model (`src/shared/chunk-schema.ts`)

One chunk per leaf. The anchor is the leaf's most specific citation — the citation an answer will cite.

| Field            | Type                                                                     | Meaning                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`             | string                                                                   | a fixed slug built from the anchor path — e.g. `10ccr-2695.5-e-2`, `inscode-790.03-h-1`. Unique across the corpus; the validator checks this.         |
| `anchor`         | `{ path: CitationPath, citation: string }`                               | the leaf's structured path + canonical citation. The most specific citation, and the one answers cite.                                                |
| `heading`        | string (optional)                                                        | the section's heading, when it has one.                                                                                                               |
| `contextPrefix`  | string                                                                   | the D13 section header, built by one function — `"10 CCR § 2695.5 — Duties Upon Receipt of Communications; subsection (e)(2):"`.                      |
| `segments`       | `Array<{ citation: string; role: 'chapeau' \| 'anchor'; text: string }>` | ordered list of text pieces: each parent's lead-in first (role `chapeau`), in document order, then the leaf's own text (role `anchor`). All verbatim. |
| `text`           | string                                                                   | the verbatim body to cite = `segments[].text` joined by `"\n"`.                                                                                       |
| `embeddingInput` | string                                                                   | the exact string the indexing slice will embed = `contextPrefix + "\n" + text`. Stored so the D3 contextual chunking is easy to see and check.        |
| `charCount`      | number                                                                   | a simple size measure (`text.length`), independent of any tokenizer. A real `approxTokens` measure waits for the embedding-model choice (D5/D11).     |
| `source`         | `{ url, retrievedDate, instrument, sourceDocVersion }`                   | provenance, copied from the `CorpusDocument`.                                                                                                         |

Per-file wrapper: `ChunkDocument { source, chunks: Chunk[] }` — one file per section, the same as `structured/`.

Corpus-level `manifest.json`: `ChunkManifest { corpus: "ca", asOf, version, params, sections: [{ file, instrument, section, chunkCount }] }`. **`params`** records the D13 knobs in use — `{ strategy: "leaf-atom", packingThreshold: 0, contextPrefixFormat: "v1" }` — so a future D5 tuning change shows up as a clear git diff.

`segments` is the most important field. It does two things. First, it tells citation-span checking (D5) exactly which spans, and from which citations, a chunk contains. Second, it makes the chunk ready for packing: packing adds segments instead of changing the type.

## Contextual prefix & chapeau assembly

- **Contextual prefix (D13).** One function renders it (the same "one place renders every citation" rule from corpus-staging). It reuses `formatCitation` from `src/shared` for the citation part. Format: `{section citation} — {heading}; subsection {(a)(1)…}:`.
  - Drop the `— {heading}` part when the section has no heading (the §790.03 subdivisions have no per-section caption in our staged text).
  - Drop the `; subsection (…):` part when the anchor _is_ the section root. This happens for a flat section: the root has text and no children, so the root is the only leaf.
- **Chapeau assembly.** Walk from the root down to the leaf. For each parent with non-empty `text`, add a `chapeau` segment, in document order. Then add the leaf's `text` as the `anchor` segment. Every segment's text is copied verbatim from the `structured/` node. The chunker adds nothing and changes nothing.

**Chapeau depth.** We include the full chain of parents. For example, §790.03's root lead-in goes into every chunk below it. This is correct: each chunk carries every lead-in that controls the leaf. The cost is that short lead-ins repeat across sibling chunks, which actually helps retrieval. If a chapeau chain is ever too long for an embedding window, we can cap the depth — that is a D5 tuning task, and it does not change the schema.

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

This mirrors `validateCorpus`. It fails loudly, naming the section and the reason. It runs both as `pnpm run validate:chunks` and as a Vitest suite, so `pnpm test` covers it. (CI wiring comes in M3, but the script is ready for CI now.)

1. **Reproducibility + coverage** _(key check)_ — for every section, the committed `chunks/<file>.json` must equal `chunkDocument(structured doc)` exactly (order-insensitive stable-stringify, the same way `validateCorpus` compares). Every `structured/` section must have a chunk file, and `chunks/` must have no extra files. This proves the committed artifact is a faithful, regenerable function of `structured/`. There is no second source of truth.
2. **Schema** — every chunk file must pass `chunkDocumentSchema`; `manifest.json` must pass `chunkManifestSchema`.
3. **Span fidelity** _(key check)_ — every `segment.text` must appear **verbatim** in the matching `structured/` node's `text`, so chunking dropped and changed nothing. And **every leaf in `structured/` must be the anchor of exactly one chunk** (none dropped, none duplicated). This is the chunk version of corpus-staging's round-trip check.
4. **Citation & prefix invariants** — for every chunk: `anchor.citation === formatCitation(anchor.path)`, and it round-trips through `parseCitation`. All `id`s and all `anchor.citation`s are unique across the corpus. `embeddingInput === contextPrefix + "\n" + text`. `contextPrefix` re-renders the same way from `anchor.path` + `heading`. And each chunk's `section`/`instrument` match its manifest entry.

**Error handling.** The chunker fails **loudly**. An empty-text leaf, a citation that does not round-trip, or any structural problem throws an error that names the citation. It never emits a broken chunk. This is "refuse rather than guess," applied to tooling.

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

`corpus/` stays a **top-level** directory, outside `src/`. So chunk data never enters the Worker bundle. It is a Node-side ingest input that later becomes Postgres rows.

This slice adds to the two D8 domain folders from corpus-staging (`src/shared`, `src/ingest`). It extends their public `index.ts` surfaces. The import-boundary lint rule is already active and still applies: modules import `#/shared` / `#/ingest`, not their internals.

Tooling: no new dependencies. `zod`, `tsx`, and `vitest` are already pinned. Two new scripts:

```json
"chunk:corpus":    "tsx src/ingest/chunk-corpus.ts",
"validate:chunks": "vitest run src/ingest/chunks.validate.test.ts",
```

## Acceptance criteria (done = all green)

- `corpus/ca/chunks/*.json` + `manifest.json` are present — one chunk file per `structured/` section — and regenerate deterministically with `pnpm run chunk:corpus`.
- `pnpm run validate:chunks` is green (reproducibility + schema + span-fidelity + leaf-coverage + citation/prefix invariants).
- `pnpm test` includes the chunk unit tests and the real-corpus chunk suite, and is green.
- `src/shared` + `src/ingest` public surfaces export the new chunk API; `pnpm run lint` (with the import-boundary rule) and `pnpm run typecheck` are green.
- `pnpm run build` is green, and chunk data is **not** in the Worker bundle.

## Corpus currency & updates

The chunk artifact is a pure function of `structured/`. So a corpus refresh flows through with no extra work: re-fetch official text → re-run `parse:corpus` → re-run `chunk:corpus` → `validate:corpus` + `validate:chunks`. The manifest's `asOf`/`version` and each chunk's `source.sourceDocVersion` carry the "as of {date}" stamp that an M2 answer card can show. Because chunks are committed, a tuning change (D5) or a legal amendment shows up as a reviewable git diff on `chunks/`.

## Out of scope (deferred, not dropped)

Packing threshold / chunk size / overlap (D13/D5) · contextual-prefix _tuning_ beyond the v1 format · embedding · BM25 / Postgres FTS indexing · Postgres / pgvector / Hyperdrive · the agentic retrieval loop and query-complexity gate (D3) · answer generation + refuse-if-unsupported guard · cross-reference _resolution_ (the D3 loop) · the DOI exam golden set (M3) · New York (the D12 deferred second state).

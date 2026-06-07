import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  chunkDocumentSchema,
  chunkManifestSchema,
  corpusDocumentSchema,
  corpusManifestSchema,
  formatCitation,
  parseCitation,
} from '#/shared'
import type {
  ChunkDocument,
  ChunkManifest,
  CorpusDocument,
  CorpusNode,
} from '#/shared'
import { chunkDocument } from './chunk'
import { renderContextPrefix } from './contextual-prefix'
import { stableStringify } from './stable-json'
import type { ValidationResult } from './validate-corpus'

function walk(node: CorpusNode, visit: (n: CorpusNode) => void): void {
  visit(node)
  for (const child of node.children) walk(child, visit)
}

/**
 * Validate the committed chunk artifact under `dir/chunks/` against
 * `dir/structured/`. This validator TRUSTS `structured/` as the source of truth
 * and re-derives the chunks from it; `validateCorpus` is what guards the
 * raw -> structured boundary. So validateChunks guards the structured -> chunks
 * boundary only.
 */
export function validateChunks(dir: string): ValidationResult {
  const errors: Array<string> = []
  const structuredDir = join(dir, 'structured')
  const chunksDir = join(dir, 'chunks')

  const chunkManifestParse = chunkManifestSchema.safeParse(
    JSON.parse(readFileSync(join(chunksDir, 'manifest.json'), 'utf8')),
  )
  if (!chunkManifestParse.success) {
    return {
      ok: false,
      errors: [
        `chunks/manifest.json failed schema: ${chunkManifestParse.error.message}`,
      ],
    }
  }
  const manifest: ChunkManifest = chunkManifestParse.data

  const corpusManifestParse = corpusManifestSchema.safeParse(
    JSON.parse(readFileSync(join(structuredDir, 'manifest.json'), 'utf8')),
  )
  if (!corpusManifestParse.success) {
    return {
      ok: false,
      errors: [
        `structured/manifest.json failed schema: ${corpusManifestParse.error.message}`,
      ],
    }
  }
  const corpusManifest = corpusManifestParse.data

  // Coverage: the chunk manifest must list exactly the structured sections.
  const corpusFiles = new Set(corpusManifest.sections.map((s) => s.file))
  const chunkFiles = new Set(manifest.sections.map((s) => s.file))
  for (const f of corpusFiles) {
    if (!chunkFiles.has(f)) {
      errors.push(
        `coverage: structured section ${f} has no chunk manifest entry`,
      )
    }
  }
  for (const f of chunkFiles) {
    if (!corpusFiles.has(f)) {
      errors.push(
        `coverage: chunk manifest entry ${f} has no structured section`,
      )
    }
  }

  // Coverage: no unexpected files in chunks/.
  const expectedChunkFiles = new Set([
    'manifest.json',
    ...manifest.sections.map((s) => `${s.file}.json`),
  ])
  for (const f of readdirSync(chunksDir)) {
    if (!expectedChunkFiles.has(f)) {
      errors.push(`chunks/: unexpected file ${f}`)
    }
  }

  const allIds = new Set<string>()
  const allAnchors = new Set<string>()

  for (const entry of manifest.sections) {
    const structuredPath = join(structuredDir, `${entry.file}.json`)
    const chunkPath = join(chunksDir, `${entry.file}.json`)
    if (!existsSync(structuredPath)) {
      errors.push(`coverage: missing structured/${entry.file}.json`)
      continue
    }
    if (!existsSync(chunkPath)) {
      errors.push(`coverage: missing chunks/${entry.file}.json`)
      continue
    }

    const structuredParse = corpusDocumentSchema.safeParse(
      JSON.parse(readFileSync(structuredPath, 'utf8')),
    )
    if (!structuredParse.success) {
      errors.push(
        `${entry.file}: structured JSON failed schema: ${structuredParse.error.message}`,
      )
      continue
    }
    const structured: CorpusDocument = structuredParse.data

    const chunkParse = chunkDocumentSchema.safeParse(
      JSON.parse(readFileSync(chunkPath, 'utf8')),
    )
    if (!chunkParse.success) {
      errors.push(
        `${entry.file}: chunk JSON failed schema: ${chunkParse.error.message}`,
      )
      continue
    }
    const chunkDoc: ChunkDocument = chunkParse.data

    // Reproducibility: chunk file must equal a fresh chunkDocument(structured).
    let regenerated: ChunkDocument
    try {
      regenerated = chunkDocument(structured)
    } catch (e) {
      errors.push(`${entry.file}: chunker threw: ${(e as Error).message}`)
      continue
    }
    if (stableStringify(regenerated) !== stableStringify(chunkDoc)) {
      errors.push(
        `${entry.file}: chunk JSON does not reproduce from structured (re-run chunk:corpus)`,
      )
    }

    if (entry.chunkCount !== chunkDoc.chunks.length) {
      errors.push(
        `${entry.file}: manifest chunkCount ${entry.chunkCount} does not equal ${chunkDoc.chunks.length} chunks`,
      )
    }

    // Build citation -> text and the leaf set from structured.
    const nodeText = new Map<string, string>()
    const leaves = new Set<string>()
    walk(structured.root, (n) => {
      nodeText.set(n.citation, n.text)
      if (n.children.length === 0) leaves.add(n.citation)
    })

    const anchors = new Set(chunkDoc.chunks.map((c) => c.anchor.citation))
    for (const leaf of leaves) {
      if (!anchors.has(leaf))
        errors.push(`${entry.file}: leaf ${leaf} has no chunk`)
    }
    for (const anchor of anchors) {
      if (!leaves.has(anchor)) {
        errors.push(
          `${entry.file}: chunk anchor ${anchor} is not a leaf in structured`,
        )
      }
    }

    for (const c of chunkDoc.chunks) {
      // Span fidelity: every segment text appears verbatim in its cited node.
      for (const seg of c.segments) {
        const nodeTextForSeg = nodeText.get(seg.citation)
        if (nodeTextForSeg === undefined) {
          errors.push(
            `${entry.file}: chunk ${c.id} segment cites ${seg.citation}, which is absent from structured`,
          )
        } else if (!nodeTextForSeg.includes(seg.text)) {
          errors.push(
            `${entry.file}: chunk ${c.id} segment text for ${seg.citation} is not verbatim in structured`,
          )
        }
      }
      if (c.text !== c.segments.map((s) => s.text).join('\n')) {
        errors.push(
          `${entry.file}: chunk ${c.id} text does not equal its segments joined by a newline`,
        )
      }
      if (c.embeddingInput !== `${c.contextPrefix}\n${c.text}`) {
        errors.push(
          `${entry.file}: chunk ${c.id} embeddingInput is not contextPrefix + newline + text`,
        )
      }
      if (c.charCount !== c.text.length) {
        errors.push(
          `${entry.file}: chunk ${c.id} charCount ${c.charCount} does not equal text length ${c.text.length}`,
        )
      }
      if (c.contextPrefix !== renderContextPrefix(c.anchor.path, c.heading)) {
        errors.push(
          `${entry.file}: chunk ${c.id} contextPrefix is not deterministic`,
        )
      }
      if (c.anchor.citation !== formatCitation(c.anchor.path)) {
        errors.push(
          `${entry.file}: chunk ${c.id} anchor.citation does not match formatCitation(path)`,
        )
      }
      try {
        if (
          stableStringify(parseCitation(c.anchor.citation)) !==
          stableStringify(c.anchor.path)
        ) {
          errors.push(
            `${entry.file}: chunk ${c.id} anchor citation does not round-trip through parseCitation`,
          )
        }
      } catch {
        errors.push(
          `${entry.file}: chunk ${c.id} anchor citation is unparseable`,
        )
      }
      if (allIds.has(c.id))
        errors.push(`${entry.file}: duplicate chunk id ${c.id}`)
      allIds.add(c.id)
      if (allAnchors.has(c.anchor.citation)) {
        errors.push(
          `${entry.file}: duplicate anchor citation ${c.anchor.citation}`,
        )
      }
      allAnchors.add(c.anchor.citation)
      if (
        c.anchor.path.section !== entry.section ||
        c.anchor.path.instrument !== entry.instrument
      ) {
        errors.push(
          `${entry.file}: chunk ${c.id} section/instrument mismatches the manifest`,
        )
      }
    }
  }

  return { ok: errors.length === 0, errors }
}

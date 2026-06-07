import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  corpusDocumentSchema,
  corpusManifestSchema,
  formatCitation,
  parseCitation,
} from '#/shared'
import type {
  CorpusDocument,
  CorpusManifest,
  CorpusNode,
  SectionMeta,
} from '#/shared'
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

  const manifestJson: unknown = JSON.parse(
    readFileSync(join(structuredDir, 'manifest.json'), 'utf8'),
  )
  const manifestParse = corpusManifestSchema.safeParse(manifestJson)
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
    const doc: CorpusDocument = schema.data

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
      // Text cleanliness: no node may carry leading/trailing whitespace. The
      // round-trip check can't catch a trailing newline on the document's last
      // node (normalizeForCompare strips it from both sides — see PR #1), so
      // this is the invariant that does.
      if (/^\s|\s$/.test(n.text)) {
        errors.push(
          `${entry.file}: node "${n.citation}" text has leading or trailing whitespace`,
        )
      }
      if (n.citation !== formatCitation(n.path)) {
        errors.push(
          `${entry.file}: citation "${n.citation}" does not match formatCitation(path)`,
        )
      }
      // Defense-in-depth: parseCitation can only diverge from formatCitation for
      // malformed section numbers (e.g. whitespace), which the schema doesn't forbid.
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

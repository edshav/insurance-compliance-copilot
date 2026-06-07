import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { chunkDocument } from './chunk'
import { parseSection } from './parse-section'
import { validateChunks } from './validate-chunks'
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
  const dir = mkdtempSync(join(tmpdir(), 'chunks-'))
  const structuredDir = join(dir, 'structured')
  const chunksDir = join(dir, 'chunks')
  mkdirSync(structuredDir)
  mkdirSync(chunksDir)

  const structured = parseSection(raw, meta)
  writeFileSync(
    join(structuredDir, 'sec.json'),
    JSON.stringify(structured, null, 2),
  )
  writeFileSync(
    join(structuredDir, 'manifest.json'),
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

  const chunks = chunkDocument(structured)
  writeFileSync(join(chunksDir, 'sec.json'), JSON.stringify(chunks, null, 2))
  writeFileSync(
    join(chunksDir, 'manifest.json'),
    JSON.stringify(
      {
        corpus: 'ca',
        asOf: '2026-06-06',
        version: '1',
        params: {
          strategy: 'leaf-atom',
          packingThreshold: 0,
          contextPrefixFormat: 'v1',
        },
        sections: [
          {
            file: 'sec',
            instrument: meta.instrument,
            section: meta.section,
            chunkCount: chunks.chunks.length,
          },
        ],
      },
      null,
      2,
    ),
  )
  return dir
}

describe('validateChunks', () => {
  let dir: string
  beforeEach(() => {
    dir = makeCorpus()
  })

  it('passes for a faithful chunk artifact', () => {
    expect(validateChunks(dir)).toEqual({ ok: true, errors: [] })
  })

  it('fails when a chunk file drifts from structured', () => {
    const tampered = chunkDocument(
      parseSection('§ 9999.1. Test Heading\n(a) TAMPERED.\n(b) Second.', meta),
    )
    writeFileSync(
      join(dir, 'chunks', 'sec.json'),
      JSON.stringify(tampered, null, 2),
    )
    const result = validateChunks(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/reproduce|verbatim/i)
  })

  it('fails when a leaf has no chunk', () => {
    const dropped = chunkDocument(parseSection(raw, meta))
    dropped.chunks = dropped.chunks.filter(
      (c) => c.anchor.citation !== '10 CCR § 9999.1(b)',
    )
    writeFileSync(
      join(dir, 'chunks', 'sec.json'),
      JSON.stringify(dropped, null, 2),
    )
    const result = validateChunks(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/leaf|chunkCount/i)
  })

  it('fails when chunks/ has an unexpected file', () => {
    writeFileSync(join(dir, 'chunks', 'stray.json'), '{}')
    const result = validateChunks(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/unexpected file/i)
  })

  it('fails when the chunk manifest lists a section absent from structured', () => {
    const manifestPath = join(dir, 'chunks', 'manifest.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      sections: Array<unknown>
    }
    manifest.sections.push({
      file: 'ghost',
      instrument: '10 CCR',
      section: '9999.9',
      chunkCount: 1,
    })
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
    const result = validateChunks(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/no structured section/i)
  })
})

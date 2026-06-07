import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { parseSection } from './parse-section'
import { validateCorpus } from './validate-corpus'
import { formatCitation } from '#/shared'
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

  it('fails when a structured file violates the schema', () => {
    const badDoc = parseSection(raw, meta)
    badDoc.root.citation = '' // violates corpusNodeSchema (citation min(1))
    writeFileSync(
      join(dir, 'structured', 'sec.json'),
      JSON.stringify(badDoc, null, 2),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/failed schema/i)
  })

  it('fails on an unexpected stray file in structured/', () => {
    writeFileSync(join(dir, 'structured', 'stray.json'), '{}')
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/unexpected file/i)
  })

  it('fails when a citation does not match its path', () => {
    const doc = parseSection(raw, meta)
    doc.root.children[0].citation = '10 CCR § 9999.1(z)' // path is (a), citation says (z)
    writeFileSync(
      join(dir, 'structured', 'sec.json'),
      JSON.stringify(doc, null, 2),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/does not match formatCitation/i)
  })

  it('fails on a duplicate citation within a document', () => {
    const doc = parseSection(raw, meta)
    doc.root.children[1].citation = doc.root.children[0].citation
    doc.root.children[1].path = doc.root.children[0].path
    doc.root.children[1].label = doc.root.children[0].label
    writeFileSync(
      join(dir, 'structured', 'sec.json'),
      JSON.stringify(doc, null, 2),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/duplicate citation/i)
  })

  it('fails on node text with trailing whitespace the round-trip check would mask', () => {
    // The PR #1 masked case: a trailing '\n' on the *last* node lands exactly
    // where normalizeForCompare strips it, so the round-trip check passes. The
    // explicit whitespace invariant must still catch it.
    const doc = parseSection(raw, meta)
    doc.root.children[1].text = `${doc.root.children[1].text}\n`
    writeFileSync(
      join(dir, 'structured', 'sec.json'),
      JSON.stringify(doc, null, 2),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/trailing whitespace/i)
  })

  it('fails when a node section/instrument disagrees with the manifest', () => {
    const doc = parseSection(raw, meta)
    doc.root.path = { ...doc.root.path, section: '0000.0' }
    doc.root.citation = formatCitation(doc.root.path)
    writeFileSync(
      join(dir, 'structured', 'sec.json'),
      JSON.stringify(doc, null, 2),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/mismatching the manifest/i)
  })
})

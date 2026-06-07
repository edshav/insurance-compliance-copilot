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
  writeFileSync(join(dir, 'structured', 'sec.json'), JSON.stringify(parseSection(raw, meta), null, 2))
  writeFileSync(
    join(dir, 'structured', 'manifest.json'),
    JSON.stringify({ corpus: 'ca', asOf: '2026-06-06', version: '1', sections: [{ file: 'sec', ...meta }] }, null, 2),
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
    writeFileSync(join(dir, 'structured', 'sec.json'), JSON.stringify(parseSection('§ 9999.1. Test Heading\n(a) TAMPERED.', meta), null, 2))
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/round-trip|reproduce/i)
  })

  it('fails when a manifest section has no structured file', () => {
    writeFileSync(
      join(dir, 'structured', 'manifest.json'),
      JSON.stringify({ corpus: 'ca', asOf: '2026-06-06', version: '1', sections: [{ file: 'sec', ...meta }, { file: 'missing', ...meta }] }, null, 2),
    )
    const result = validateCorpus(dir)
    expect(result.ok).toBe(false)
    expect(result.errors.join('\n')).toMatch(/missing/i)
  })
})

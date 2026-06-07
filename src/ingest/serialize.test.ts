import { describe, expect, it } from 'vitest'
import { parseSection } from './parse-section'
import { serializeDocument } from './serialize'
import type { SectionMeta } from '#/shared'

const meta: SectionMeta = {
  instrument: '10 CCR',
  section: '9999.1',
  url: 'https://example.gov/9999.1',
  retrievedDate: '2026-06-06',
  sourceDocVersion: '1',
}

describe('serializeDocument', () => {
  it('is the inverse of parseSection (round-trips)', () => {
    const raw = [
      '§ 9999.1. Test Heading',
      'Lead-in text.',
      '(a) First subsection.',
      '(1) A paragraph.',
      '(A) A subparagraph.',
      '(b) Second subsection.',
      'continued.',
    ].join('\n')
    expect(serializeDocument(parseSection(raw, meta))).toBe(raw)
  })

  it('round-trips a section with no heading and no lead-in', () => {
    const raw = ['§ 9999.2.', '(a) Only.'].join('\n')
    expect(
      serializeDocument(parseSection(raw, { ...meta, section: '9999.2' })),
    ).toBe(raw)
  })
})

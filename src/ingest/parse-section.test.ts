import { describe, expect, it } from 'vitest'
import { parseSection } from './parse-section'
import type { SectionMeta } from '#/shared'

const meta: SectionMeta = {
  instrument: '10 CCR',
  section: '9999.1',
  url: 'https://example.gov/9999.1',
  retrievedDate: '2026-06-06',
  sourceDocVersion: '1',
}

const raw = [
  '§ 9999.1. Test Heading',
  'Lead-in text.',
  '(a) First subsection.',
  '(1) A paragraph.',
  '(A) A subparagraph.',
  '(b) Second subsection.',
].join('\n')

describe('parseSection', () => {
  it('builds a nested tree with citation paths', () => {
    const doc = parseSection(raw, meta)
    expect(doc.source).toEqual({
      url: meta.url,
      retrievedDate: meta.retrievedDate,
      instrument: '10 CCR',
      sectionLabel: '§ 9999.1',
      sourceDocVersion: '1',
    })
    expect(doc.root.label).toBe('§ 9999.1')
    expect(doc.root.heading).toBe('Test Heading')
    expect(doc.root.text).toBe('Lead-in text.')
    expect(doc.root.children.map((c) => c.label)).toEqual(['(a)', '(b)'])

    const a = doc.root.children[0]
    expect(a.citation).toBe('10 CCR § 9999.1(a)')
    expect(a.text).toBe('First subsection.')
    const a1 = a.children[0]
    expect(a1.citation).toBe('10 CCR § 9999.1(a)(1)')
    const a1A = a1.children[0]
    expect(a1A.citation).toBe('10 CCR § 9999.1(a)(1)(A)')
    expect(a1A.text).toBe('A subparagraph.')
  })

  it('treats a section with no heading correctly', () => {
    const doc = parseSection('§ 9999.2.\n(a) Only.', {
      ...meta,
      section: '9999.2',
    })
    expect(doc.root.heading).toBeUndefined()
    expect(doc.root.text).toBe('')
    expect(doc.root.children[0].text).toBe('Only.')
  })

  it('appends continuation lines to the current node', () => {
    const doc = parseSection('§ 9999.3.\n(a) Line one.\ncontinued.', {
      ...meta,
      section: '9999.3',
    })
    expect(doc.root.children[0].text).toBe('Line one.\ncontinued.')
  })

  it('does not leak the file-final newline into the last node text', () => {
    // Real corpus files end in a POSIX newline; rawText.split('\n') yields a
    // trailing '' that must not append a spurious '\n' to the last node.
    const doc = parseSection('§ 9999.4.\n(a) Only text.\n', {
      ...meta,
      section: '9999.4',
    })
    expect(doc.root.children[0].text).toBe('Only text.')
  })
})

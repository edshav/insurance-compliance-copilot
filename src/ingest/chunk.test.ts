import { describe, expect, it } from 'vitest'
import { chunkDocument } from './chunk'
import type { CorpusDocument } from '#/shared'

const source = {
  url: 'https://example.gov/9999.1',
  retrievedDate: '2026-06-06',
  instrument: '10 CCR' as const,
  sectionLabel: '§ 9999.1',
  sourceDocVersion: '1',
}

function doc(): CorpusDocument {
  return {
    source,
    root: {
      label: '§ 9999.1',
      heading: 'Test Heading',
      path: {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section: '9999.1',
        subsectionPath: [],
      },
      citation: '10 CCR § 9999.1',
      text: 'Root lead-in.',
      children: [
        {
          label: '(a)',
          path: {
            jurisdiction: 'CA',
            instrument: '10 CCR',
            section: '9999.1',
            subsectionPath: ['a'],
          },
          citation: '10 CCR § 9999.1(a)',
          text: 'First subsection lead-in.',
          children: [
            {
              label: '(1)',
              path: {
                jurisdiction: 'CA',
                instrument: '10 CCR',
                section: '9999.1',
                subsectionPath: ['a', '1'],
              },
              citation: '10 CCR § 9999.1(a)(1)',
              text: 'Paragraph one.',
              children: [],
            },
            {
              label: '(2)',
              path: {
                jurisdiction: 'CA',
                instrument: '10 CCR',
                section: '9999.1',
                subsectionPath: ['a', '2'],
              },
              citation: '10 CCR § 9999.1(a)(2)',
              text: 'Paragraph two.',
              children: [],
            },
          ],
        },
        {
          label: '(b)',
          path: {
            jurisdiction: 'CA',
            instrument: '10 CCR',
            section: '9999.1',
            subsectionPath: ['b'],
          },
          citation: '10 CCR § 9999.1(b)',
          text: 'Second subsection.',
          children: [],
        },
      ],
    },
  }
}

describe('chunkDocument', () => {
  it('emits one chunk per leaf, in document order', () => {
    const out = chunkDocument(doc())
    expect(out.chunks.map((c) => c.anchor.citation)).toEqual([
      '10 CCR § 9999.1(a)(1)',
      '10 CCR § 9999.1(a)(2)',
      '10 CCR § 9999.1(b)',
    ])
  })

  it('folds every ancestor lead-in into a chunk, with provenance', () => {
    const a1 = chunkDocument(doc()).chunks[0]
    expect(a1.segments).toEqual([
      { citation: '10 CCR § 9999.1', role: 'chapeau', text: 'Root lead-in.' },
      {
        citation: '10 CCR § 9999.1(a)',
        role: 'chapeau',
        text: 'First subsection lead-in.',
      },
      {
        citation: '10 CCR § 9999.1(a)(1)',
        role: 'anchor',
        text: 'Paragraph one.',
      },
    ])
    expect(a1.text).toBe(
      'Root lead-in.\nFirst subsection lead-in.\nParagraph one.',
    )
  })

  it('builds id, heading, contextPrefix, embeddingInput, and charCount', () => {
    const a1 = chunkDocument(doc()).chunks[0]
    expect(a1.id).toBe('10ccr-9999.1-a-1')
    expect(a1.heading).toBe('Test Heading')
    expect(a1.contextPrefix).toBe(
      '10 CCR § 9999.1 — Test Heading; subsection (a)(1):',
    )
    expect(a1.embeddingInput).toBe(`${a1.contextPrefix}\n${a1.text}`)
    expect(a1.charCount).toBe(a1.text.length)
  })

  it('skips empty-text ancestors (no chapeau segment for them)', () => {
    const d = doc()
    d.root.text = ''
    const b = chunkDocument(d).chunks.find(
      (c) => c.anchor.citation === '10 CCR § 9999.1(b)',
    )
    expect(b?.segments).toEqual([
      {
        citation: '10 CCR § 9999.1(b)',
        role: 'anchor',
        text: 'Second subsection.',
      },
    ])
  })

  it('throws on a leaf with empty text', () => {
    const d = doc()
    d.root.children[1].text = ''
    expect(() => chunkDocument(d)).toThrow(/empty text/)
  })

  it('handles a flat section whose root is the only leaf', () => {
    const flat: CorpusDocument = {
      source,
      root: {
        label: '§ 9999.2',
        path: {
          jurisdiction: 'CA',
          instrument: '10 CCR',
          section: '9999.2',
          subsectionPath: [],
        },
        citation: '10 CCR § 9999.2',
        text: 'Only text.',
        children: [],
      },
    }
    const out = chunkDocument(flat)
    expect(out.chunks).toHaveLength(1)
    expect(out.chunks[0].id).toBe('10ccr-9999.2')
    expect(out.chunks[0].contextPrefix).toBe('10 CCR § 9999.2:')
    expect(out.chunks[0].segments).toEqual([
      { citation: '10 CCR § 9999.2', role: 'anchor', text: 'Only text.' },
    ])
  })

  it('skips an empty-text intermediate node but still recurses through it', () => {
    const d = doc()
    d.root.children[0].text = '' // (a): empty lead-in, but keeps children (1),(2)
    const out = chunkDocument(d)
    expect(out.chunks.map((c) => c.anchor.citation)).toEqual([
      '10 CCR § 9999.1(a)(1)',
      '10 CCR § 9999.1(a)(2)',
      '10 CCR § 9999.1(b)',
    ])
    expect(out.chunks[0].segments).toEqual([
      { citation: '10 CCR § 9999.1', role: 'chapeau', text: 'Root lead-in.' },
      {
        citation: '10 CCR § 9999.1(a)(1)',
        role: 'anchor',
        text: 'Paragraph one.',
      },
    ])
  })

  it('throws when a leaf citation does not match formatCitation(path)', () => {
    const d = doc()
    d.root.children[1].citation = '10 CCR § WRONG'
    expect(() => chunkDocument(d)).toThrow(/does not match formatCitation/)
  })

  it('handles an Ins. Code document (instrument slug + Cal. citation, no heading)', () => {
    const insDoc: CorpusDocument = {
      source: {
        url: 'https://example.gov/790.03',
        retrievedDate: '2026-06-06',
        instrument: 'Ins. Code',
        sectionLabel: '§ 790.03',
        sourceDocVersion: '1',
      },
      root: {
        label: '§ 790.03',
        path: {
          jurisdiction: 'CA',
          instrument: 'Ins. Code',
          section: '790.03',
          subsectionPath: [],
        },
        citation: 'Cal. Ins. Code § 790.03',
        text: 'The following are hereby defined as unfair practices:',
        children: [
          {
            label: '(h)',
            path: {
              jurisdiction: 'CA',
              instrument: 'Ins. Code',
              section: '790.03',
              subsectionPath: ['h'],
            },
            citation: 'Cal. Ins. Code § 790.03(h)',
            text: 'Knowingly committing the following:',
            children: [
              {
                label: '(1)',
                path: {
                  jurisdiction: 'CA',
                  instrument: 'Ins. Code',
                  section: '790.03',
                  subsectionPath: ['h', '1'],
                },
                citation: 'Cal. Ins. Code § 790.03(h)(1)',
                text: 'Misrepresenting facts.',
                children: [],
              },
            ],
          },
        ],
      },
    }
    const out = chunkDocument(insDoc)
    expect(out.chunks).toHaveLength(1)
    const c = out.chunks[0]
    expect(c.id).toBe('inscode-790.03-h-1')
    expect(c.anchor.citation).toBe('Cal. Ins. Code § 790.03(h)(1)')
    expect(c.contextPrefix).toBe('Cal. Ins. Code § 790.03; subsection (h)(1):')
    expect(c.segments).toEqual([
      {
        citation: 'Cal. Ins. Code § 790.03',
        role: 'chapeau',
        text: 'The following are hereby defined as unfair practices:',
      },
      {
        citation: 'Cal. Ins. Code § 790.03(h)',
        role: 'chapeau',
        text: 'Knowingly committing the following:',
      },
      {
        citation: 'Cal. Ins. Code § 790.03(h)(1)',
        role: 'anchor',
        text: 'Misrepresenting facts.',
      },
    ])
  })
})

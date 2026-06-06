import { describe, expect, it } from 'vitest'
import { corpusNodeSchema, corpusDocumentSchema } from './corpus-schema'

const leaf = {
  label: '(1)',
  path: { jurisdiction: 'CA', instrument: '10 CCR', section: '2695.7', subsectionPath: ['b', '1'] },
  citation: '10 CCR § 2695.7(b)(1)',
  text: 'A leaf.',
  children: [],
}

describe('corpusNodeSchema', () => {
  it('accepts a well-formed recursive node', () => {
    const node = { ...leaf, label: '(b)', path: { ...leaf.path, subsectionPath: ['b'] }, citation: '10 CCR § 2695.7(b)', text: '', children: [leaf] }
    expect(corpusNodeSchema.safeParse(node).success).toBe(true)
  })

  it('rejects a node missing required text', () => {
    const bad = { ...leaf, text: undefined }
    expect(corpusNodeSchema.safeParse(bad).success).toBe(false)
  })
})

describe('corpusDocumentSchema', () => {
  it('accepts a document with source provenance and a root', () => {
    const doc = {
      source: {
        url: 'https://example.gov/2695.7',
        retrievedDate: '2026-06-06',
        instrument: '10 CCR',
        sectionLabel: '§ 2695.7',
        sourceDocVersion: '1',
      },
      root: { ...leaf, label: '§ 2695.7', path: { ...leaf.path, subsectionPath: [] }, citation: '10 CCR § 2695.7', text: '', children: [] },
    }
    expect(corpusDocumentSchema.safeParse(doc).success).toBe(true)
  })
})

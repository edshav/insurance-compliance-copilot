import { describe, expect, it } from 'vitest'
import {
  corpusNodeSchema,
  corpusDocumentSchema,
  corpusManifestSchema,
} from './corpus-schema'

const leaf = {
  label: '(1)',
  path: {
    jurisdiction: 'CA',
    instrument: '10 CCR',
    section: '2695.7',
    subsectionPath: ['b', '1'],
  },
  citation: '10 CCR § 2695.7(b)(1)',
  text: 'A leaf.',
  children: [],
}

describe('corpusNodeSchema', () => {
  it('accepts a well-formed recursive node', () => {
    const node = {
      ...leaf,
      label: '(b)',
      path: { ...leaf.path, subsectionPath: ['b'] },
      citation: '10 CCR § 2695.7(b)',
      text: '',
      children: [leaf],
    }
    expect(corpusNodeSchema.safeParse(node).success).toBe(true)
  })

  it('rejects a node missing required text', () => {
    const bad = { ...leaf, text: undefined }
    expect(corpusNodeSchema.safeParse(bad).success).toBe(false)
  })

  it('accepts empty text on a structural (section-level) node', () => {
    const node = {
      label: '§ 2695.7',
      path: {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section: '2695.7',
        subsectionPath: [],
      },
      citation: '10 CCR § 2695.7',
      text: '',
      children: [],
    }
    expect(corpusNodeSchema.safeParse(node).success).toBe(true)
  })

  it('rejects a node with an empty citation', () => {
    const bad = {
      label: '(1)',
      path: {
        jurisdiction: 'CA',
        instrument: '10 CCR',
        section: '2695.7',
        subsectionPath: ['b', '1'],
      },
      citation: '',
      text: 'x',
      children: [],
    }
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
      root: {
        ...leaf,
        label: '§ 2695.7',
        path: { ...leaf.path, subsectionPath: [] },
        citation: '10 CCR § 2695.7',
        text: '',
        children: [],
      },
    }
    expect(corpusDocumentSchema.safeParse(doc).success).toBe(true)
  })

  it('rejects a document whose source url is not https', () => {
    const doc = {
      source: {
        url: 'http://example.gov/2695.7',
        retrievedDate: '2026-06-06',
        instrument: '10 CCR',
        sectionLabel: '§ 2695.7',
        sourceDocVersion: '1',
      },
      root: {
        label: '§ 2695.7',
        path: {
          jurisdiction: 'CA',
          instrument: '10 CCR',
          section: '2695.7',
          subsectionPath: [],
        },
        citation: '10 CCR § 2695.7',
        text: '',
        children: [],
      },
    }
    expect(corpusDocumentSchema.safeParse(doc).success).toBe(false)
  })

  it('rejects a document missing its root', () => {
    const doc = {
      source: {
        url: 'https://example.gov/2695.7',
        retrievedDate: '2026-06-06',
        instrument: '10 CCR',
        sectionLabel: '§ 2695.7',
        sourceDocVersion: '1',
      },
    }
    expect(corpusDocumentSchema.safeParse(doc).success).toBe(false)
  })
})

describe('corpusManifestSchema', () => {
  const baseSection = {
    instrument: '10 CCR',
    section: '2695.7',
    url: 'https://example.gov/x',
    retrievedDate: '2026-06-06',
    sourceDocVersion: '1',
  }
  const manifest = (file: string) => ({
    corpus: 'ca',
    asOf: '2026-06-06',
    version: '1',
    sections: [{ ...baseSection, file }],
  })

  it('accepts safe bare filenames (with dots and hyphens)', () => {
    expect(
      corpusManifestSchema.safeParse(manifest('10-ccr-2695.07')).success,
    ).toBe(true)
    expect(
      corpusManifestSchema.safeParse(manifest('ins-code-790.03')).success,
    ).toBe(true)
  })

  it('rejects a file field containing path separators or traversal', () => {
    expect(corpusManifestSchema.safeParse(manifest('../secrets')).success).toBe(
      false,
    )
    expect(corpusManifestSchema.safeParse(manifest('a/b')).success).toBe(false)
    expect(corpusManifestSchema.safeParse(manifest('.hidden')).success).toBe(
      false,
    )
  })
})

import { describe, expect, it } from 'vitest'
import {
  chunkDocumentSchema,
  chunkManifestSchema,
  chunkSchema,
  chunkSegmentSchema,
} from './chunk-schema'

const chunk = {
  id: '10ccr-2695.5-e-2',
  anchor: {
    path: {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.5',
      subsectionPath: ['e', '2'],
    },
    citation: '10 CCR § 2695.5(e)(2)',
  },
  heading: 'Duties Upon Receipt of Communications',
  contextPrefix:
    '10 CCR § 2695.5 — Duties Upon Receipt of Communications; subsection (e)(2):',
  segments: [
    { citation: '10 CCR § 2695.5(e)', role: 'chapeau', text: 'Lead-in.' },
    {
      citation: '10 CCR § 2695.5(e)(2)',
      role: 'anchor',
      text: 'Provide forms.',
    },
  ],
  text: 'Lead-in.\nProvide forms.',
  embeddingInput:
    '10 CCR § 2695.5 — Duties Upon Receipt of Communications; subsection (e)(2):\nLead-in.\nProvide forms.',
  charCount: 'Lead-in.\nProvide forms.'.length,
  source: {
    url: 'https://example.gov/2695.5',
    retrievedDate: '2026-06-06',
    instrument: '10 CCR',
    sectionLabel: '§ 2695.5',
    sourceDocVersion: '1',
  },
}

describe('chunkSchema', () => {
  it('accepts a well-formed chunk', () => {
    expect(chunkSchema.safeParse(chunk).success).toBe(true)
  })

  it('rejects a chunk with no segments', () => {
    expect(chunkSchema.safeParse({ ...chunk, segments: [] }).success).toBe(
      false,
    )
  })
})

describe('chunkDocumentSchema', () => {
  it('accepts a document wrapper', () => {
    const doc = { source: chunk.source, chunks: [chunk] }
    expect(chunkDocumentSchema.safeParse(doc).success).toBe(true)
  })

  it('rejects a document with no chunks', () => {
    expect(
      chunkDocumentSchema.safeParse({ source: chunk.source, chunks: [] })
        .success,
    ).toBe(false)
  })
})

describe('chunkSegmentSchema', () => {
  it('rejects an invalid role', () => {
    expect(
      chunkSegmentSchema.safeParse({
        citation: '10 CCR § 2695.5(e)',
        role: 'body',
        text: 'x',
      }).success,
    ).toBe(false)
  })
})

describe('chunkManifestSchema', () => {
  it('accepts a manifest', () => {
    const manifest = {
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
          file: '10-ccr-2695.5',
          instrument: '10 CCR',
          section: '2695.5',
          chunkCount: 1,
        },
      ],
    }
    expect(chunkManifestSchema.safeParse(manifest).success).toBe(true)
  })

  it('rejects a section file with a path segment', () => {
    const manifest = {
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
          file: '../evil',
          instrument: '10 CCR',
          section: '2695.5',
          chunkCount: 1,
        },
      ],
    }
    expect(chunkManifestSchema.safeParse(manifest).success).toBe(false)
  })
})

import { z } from 'zod'

export const instrumentSchema = z.enum(['Ins. Code', '10 CCR'])
export type Instrument = z.infer<typeof instrumentSchema>

export const citationPathSchema = z.object({
  jurisdiction: z.literal('CA'),
  instrument: instrumentSchema,
  section: z.string(),
  subsectionPath: z.array(z.string()),
})
export type CitationPath = z.infer<typeof citationPathSchema>

export const corpusNodeSchema = z.object({
  label: z.string(),
  heading: z.string().optional(),
  path: citationPathSchema,
  citation: z.string(),
  text: z.string(),
  get children() {
    return z.array(corpusNodeSchema)
  },
})
export type CorpusNode = z.infer<typeof corpusNodeSchema>

export const corpusDocumentSchema = z.object({
  source: z.object({
    url: z.url(),
    retrievedDate: z.string(),
    instrument: instrumentSchema,
    sectionLabel: z.string(),
    sourceDocVersion: z.string(),
  }),
  root: corpusNodeSchema,
})
export type CorpusDocument = z.infer<typeof corpusDocumentSchema>

export const corpusManifestSchema = z.object({
  corpus: z.literal('ca'),
  asOf: z.string(),
  version: z.string(),
  sections: z.array(
    z.object({
      file: z.string(),
      instrument: instrumentSchema,
      section: z.string(),
      url: z.url(),
      retrievedDate: z.string(),
      sourceDocVersion: z.string(),
    }),
  ),
})
export type CorpusManifest = z.infer<typeof corpusManifestSchema>

/** Per-section provenance passed to the parser. */
export interface SectionMeta {
  instrument: Instrument
  section: string
  url: string
  retrievedDate: string
  sourceDocVersion: string
}

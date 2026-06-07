import { z } from 'zod'

export const instrumentSchema = z.enum(['Ins. Code', '10 CCR'])
export type Instrument = z.infer<typeof instrumentSchema>

const httpsUrlSchema = z.url().refine((u) => u.startsWith('https://'), {
  message: 'must be an https:// URL',
})

// YYYY-MM-DD. If `z.iso.date()` is unavailable in this zod version, fall back to
// z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be an ISO date (YYYY-MM-DD)').
const isoDateSchema = z.iso.date()

export const citationPathSchema = z.object({
  jurisdiction: z.literal('CA'),
  instrument: instrumentSchema,
  section: z.string().min(1),
  subsectionPath: z.array(z.string()),
})
export type CitationPath = z.infer<typeof citationPathSchema>

export const corpusNodeSchema = z.object({
  label: z.string().min(1),
  heading: z.string().optional(),
  path: citationPathSchema,
  citation: z.string().min(1),
  text: z.string(),
  get children() {
    return z.array(corpusNodeSchema)
  },
})
export type CorpusNode = z.infer<typeof corpusNodeSchema>

/** Per-section provenance passed to the parser; the manifest extends this with `file`. */
export const sectionMetaSchema = z.object({
  instrument: instrumentSchema,
  section: z.string().min(1),
  url: httpsUrlSchema,
  retrievedDate: isoDateSchema,
  sourceDocVersion: z.string().min(1),
})
export type SectionMeta = z.infer<typeof sectionMetaSchema>

export const corpusDocumentSchema = z.object({
  source: z.object({
    url: httpsUrlSchema,
    retrievedDate: isoDateSchema,
    instrument: instrumentSchema,
    sectionLabel: z.string().min(1),
    sourceDocVersion: z.string().min(1),
  }),
  root: corpusNodeSchema,
})
export type CorpusDocument = z.infer<typeof corpusDocumentSchema>

export const corpusManifestSchema = z.object({
  corpus: z.literal('ca'),
  asOf: isoDateSchema,
  version: z.string().min(1),
  sections: z.array(
    sectionMetaSchema.extend({
      // Safe bare filename only (lowercase alphanumerics, dots, hyphens; must start
      // alphanumeric). Forbids slashes and leading dots, preventing path traversal
      // when `file` is interpolated into filesystem paths (parse-corpus / validate-corpus).
      file: z
        .string()
        .regex(
          /^[a-z0-9][a-z0-9.-]*$/,
          'file must be a bare filename (no slashes or path segments)',
        ),
    }),
  ),
})
export type CorpusManifest = z.infer<typeof corpusManifestSchema>

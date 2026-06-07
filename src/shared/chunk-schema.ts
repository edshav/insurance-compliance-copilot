import { z } from 'zod'
import {
  citationPathSchema,
  corpusDocumentSchema,
  instrumentSchema,
} from './corpus-schema'

export const chunkSegmentSchema = z.object({
  citation: z.string().min(1),
  role: z.enum(['chapeau', 'anchor']),
  text: z.string().min(1),
})
export type ChunkSegment = z.infer<typeof chunkSegmentSchema>

export const chunkSchema = z.object({
  id: z.string().min(1),
  anchor: z.object({
    path: citationPathSchema,
    citation: z.string().min(1),
  }),
  heading: z.string().min(1).optional(),
  contextPrefix: z.string().min(1),
  segments: z.array(chunkSegmentSchema).min(1),
  text: z.string().min(1),
  embeddingInput: z.string().min(1),
  charCount: z.number().int().nonnegative(),
  // Reuse the corpus document's source shape so chunk provenance matches it exactly.
  source: corpusDocumentSchema.shape.source,
})
export type Chunk = z.infer<typeof chunkSchema>

export const chunkDocumentSchema = z.object({
  source: corpusDocumentSchema.shape.source,
  chunks: z.array(chunkSchema).min(1),
})
export type ChunkDocument = z.infer<typeof chunkDocumentSchema>

export const chunkParamsSchema = z.object({
  strategy: z.literal('leaf-atom'),
  // 0 = no packing (the current leaf-atom default; D5 tunes this up later).
  packingThreshold: z.number().int().nonnegative(),
  contextPrefixFormat: z.string().min(1),
})
export type ChunkParams = z.infer<typeof chunkParamsSchema>

export const chunkManifestSchema = z.object({
  corpus: z.literal('ca'),
  asOf: z.iso.date(),
  version: z.string().min(1),
  params: chunkParamsSchema,
  sections: z.array(
    z.object({
      // Safe bare filename only (mirrors the corpus manifest `file` rule).
      file: z
        .string()
        .regex(
          /^[a-z0-9][a-z0-9.-]*$/,
          'file must be a bare filename (no slashes or path segments)',
        ),
      instrument: instrumentSchema,
      section: z.string().min(1),
      chunkCount: z.number().int().nonnegative(),
    }),
  ),
})
export type ChunkManifest = z.infer<typeof chunkManifestSchema>

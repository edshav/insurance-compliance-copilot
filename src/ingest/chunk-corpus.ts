import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { corpusDocumentSchema, corpusManifestSchema } from '#/shared'
import type { Instrument } from '#/shared'
import { chunkDocument } from './chunk'

const corpusDir = join(process.cwd(), 'corpus', 'ca')
const structuredDir = join(corpusDir, 'structured')
const chunksDir = join(corpusDir, 'chunks')

mkdirSync(chunksDir, { recursive: true })

const manifest = corpusManifestSchema.parse(
  JSON.parse(readFileSync(join(structuredDir, 'manifest.json'), 'utf8')),
)

const sections: Array<{
  file: string
  instrument: Instrument
  section: string
  chunkCount: number
}> = []

for (const entry of manifest.sections) {
  const structured = corpusDocumentSchema.parse(
    JSON.parse(readFileSync(join(structuredDir, `${entry.file}.json`), 'utf8')),
  )
  const doc = chunkDocument(structured)
  writeFileSync(
    join(chunksDir, `${entry.file}.json`),
    `${JSON.stringify(doc, null, 2)}\n`,
  )
  sections.push({
    file: entry.file,
    instrument: entry.instrument,
    section: entry.section,
    chunkCount: doc.chunks.length,
  })
  console.log(`chunked ${entry.file} -> ${doc.chunks.length} chunks`)
}

const chunkManifest = {
  corpus: 'ca' as const,
  asOf: manifest.asOf,
  version: manifest.version,
  params: {
    strategy: 'leaf-atom' as const,
    packingThreshold: 0,
    contextPrefixFormat: 'v1',
  },
  sections,
}
writeFileSync(
  join(chunksDir, 'manifest.json'),
  `${JSON.stringify(chunkManifest, null, 2)}\n`,
)
console.log(`wrote chunks/manifest.json (${sections.length} sections)`)

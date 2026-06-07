import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { corpusManifestSchema } from '#/shared'
import type { SectionMeta } from '#/shared'
import { parseSection } from './parse-section'
import { writeJson } from './write-json'

const corpusDir = join(process.cwd(), 'corpus', 'ca')
const structuredDir = join(corpusDir, 'structured')
const rawDir = join(corpusDir, 'raw')

const manifestJson: unknown = JSON.parse(
  readFileSync(join(structuredDir, 'manifest.json'), 'utf8'),
)
const manifest = corpusManifestSchema.parse(manifestJson)

for (const entry of manifest.sections) {
  const rawText = readFileSync(join(rawDir, `${entry.file}.txt`), 'utf8')
  const meta: SectionMeta = {
    instrument: entry.instrument,
    section: entry.section,
    url: entry.url,
    retrievedDate: entry.retrievedDate,
    sourceDocVersion: entry.sourceDocVersion,
  }
  const doc = parseSection(rawText, meta)
  await writeJson(join(structuredDir, `${entry.file}.json`), doc)
  console.log(
    `parsed ${entry.file} -> ${doc.root.children.length} top-level subsections`,
  )
}

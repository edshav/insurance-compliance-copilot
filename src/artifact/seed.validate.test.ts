import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { corpusDocumentSchema, formatCitation } from '#/shared'
import type { CorpusNode } from '#/shared'
import { complianceRegisterSchema } from './register-schema'

// Build the set of every citation present in the committed corpus, keyed by the
// canonical formatCitation(path) of each node — so resolution compares structured
// paths, never hand-written strings (no "§ 2695" vs "§2695" drift).
function collectCorpusCitations(structuredDir: string): Set<string> {
  const keys = new Set<string>()
  const walk = (node: CorpusNode): void => {
    keys.add(formatCitation(node.path))
    for (const child of node.children) walk(child)
  }
  for (const file of readdirSync(structuredDir)) {
    if (file === 'manifest.json' || !file.endsWith('.json')) continue
    const json: unknown = JSON.parse(
      readFileSync(join(structuredDir, file), 'utf8'),
    )
    walk(corpusDocumentSchema.parse(json).root)
  }
  return keys
}

const seedPath = join(
  process.cwd(),
  'src',
  'artifact',
  'fixtures',
  'acme-first-party-sop.json',
)
const seedJson: unknown = JSON.parse(readFileSync(seedPath, 'utf8'))

describe('seed compliance register', () => {
  it('validates against the ComplianceRegister schema', () => {
    const result = complianceRegisterSchema.safeParse(seedJson)
    expect(result.error?.issues).toBeUndefined()
  })

  it('cites only provisions that exist in the corpus', () => {
    const register = complianceRegisterSchema.parse(seedJson)
    const corpus = collectCorpusCitations(
      join(process.cwd(), 'corpus', 'ca', 'structured'),
    )
    const unresolved: Array<string> = []
    for (const row of register.rows) {
      for (const path of row.controllingCitations) {
        const key = formatCitation(path)
        if (!corpus.has(key)) unresolved.push(`${row.id}: ${key}`)
      }
    }
    expect(unresolved).toEqual([])
  })

  it('exports the parsed seed register for runtime consumers (acmeRegister)', async () => {
    const { acmeRegister } = await import('./seed')
    expect(acmeRegister.artifactId).toBe('acme-first-party-claims-sop')
    expect(acmeRegister.rows.length).toBeGreaterThan(0)
  })
})

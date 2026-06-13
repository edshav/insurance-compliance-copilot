import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadSources } from './load'

// Matches our corpus citations: the claims-handling statute (790.03) and the
// Fair Claims regs (2695.N). Rating/underwriting cites (2360, 1861.05) don't match.
const CORPUS_CITE = /\b(790\.03|2695\.\d+)/

/** Surface candidate finding lines from extracted report text (pure). */
export function extractFindingLines(text: string): string[] {
  return text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 0 && CORPUS_CITE.test(l))
}

// CLI entry: `pnpm run eval:mine` — fetch each source PDF, extract text with
// Ghostscript, fill its sha256, and print claims-handling finding lines for
// authoring. Log-and-skip on any per-source failure; never aborts the batch.
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const sourcesFile = join(process.cwd(), 'evals', 'golden', 'sources.json')
  const stageDir = join(process.cwd(), 'evals', 'golden', 'sources')
  mkdirSync(stageDir, { recursive: true })
  const sources = loadSources(sourcesFile)

  for (const src of sources) {
    const pdf = join(stageDir, `${src.id}.pdf`)
    const txt = join(stageDir, `${src.id}.txt`)
    try {
      execFileSync('curl', ['-sSL', '-A', 'Mozilla/5.0', '-o', pdf, src.url], {
        stdio: 'ignore',
      })
      src.sha256 = createHash('sha256').update(readFileSync(pdf)).digest('hex')
      execFileSync('gs', ['-q', '-sDEVICE=txtwrite', '-o', txt, pdf], {
        stdio: 'ignore',
      })
      const findings = extractFindingLines(readFileSync(txt, 'utf8'))
      console.log(
        `\n## ${src.id} — ${findings.length} claims-handling finding lines\n${src.url}`,
      )
      for (const f of findings) console.log(`  - ${f}`)
    } catch (e) {
      console.warn(
        `SKIP ${src.id}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }
  // Persist the filled sha256 values back into the committed manifest.
  writeFileSync(sourcesFile, `${JSON.stringify(sources, null, 2)}\n`)
  console.log(`\nUpdated sha256 in ${sourcesFile}`)
}

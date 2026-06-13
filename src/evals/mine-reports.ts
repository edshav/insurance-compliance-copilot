import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { reportSourceSchema } from './schema'

// Matches our corpus citations: the claims-handling statute (790.03) and the
// Fair Claims regs (2695.N). The trailing (?!\d) bounds the right side so the
// neighboring statute 790.035 doesn't match the 790.03 prefix. Rating/
// underwriting cites (2360, 1861.05) don't match.
const CORPUS_CITE = /\b(790\.03|2695\.\d+)(?!\d)/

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
  // Parse the raw objects (not via loadSources) so any hand-added manifest field
  // survives the write-back, and validate each source INSIDE the loop so one bad
  // entry skips rather than aborting the whole batch.
  const sources = JSON.parse(readFileSync(sourcesFile, 'utf8')) as Array<
    Record<string, unknown>
  >

  for (const src of sources) {
    try {
      const { id, url } = reportSourceSchema.parse(src)
      const pdf = join(stageDir, `${id}.pdf`)
      const txt = join(stageDir, `${id}.txt`)
      execFileSync('curl', ['-sSL', '-A', 'Mozilla/5.0', '-o', pdf, url], {
        stdio: 'ignore',
      })
      // Extract first; stamp the hash only after the report fully processes, so a
      // gs failure never persists a sha256 for an un-mined source.
      execFileSync('gs', ['-q', '-sDEVICE=txtwrite', '-o', txt, pdf], {
        stdio: 'ignore',
      })
      const findings = extractFindingLines(readFileSync(txt, 'utf8'))
      src.sha256 = createHash('sha256').update(readFileSync(pdf)).digest('hex')
      console.log(
        `\n## ${id} — ${findings.length} claims-handling finding lines\n${url}`,
      )
      for (const f of findings) console.log(`  - ${f}`)
    } catch (e) {
      console.warn(
        `SKIP ${String(src.id ?? '<unknown>')}: ${e instanceof Error ? e.message : String(e)}`,
      )
    }
  }
  // Persist the filled sha256 values back into the committed manifest.
  writeFileSync(sourcesFile, `${JSON.stringify(sources, null, 2)}\n`)
  console.log(`\nUpdated sha256 in ${sourcesFile}`)
}

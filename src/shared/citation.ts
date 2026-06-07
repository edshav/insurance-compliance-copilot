import type { CitationPath, Instrument } from './corpus-schema'

function prefixFor(instrument: Instrument): string {
  return instrument === 'Ins. Code' ? 'Cal. Ins. Code §' : '10 CCR §'
}

export function formatCitation(path: CitationPath): string {
  const subs = path.subsectionPath.map((s) => `(${s})`).join('')
  return `${prefixFor(path.instrument)} ${path.section}${subs}`
}

export function parseCitation(citation: string): CitationPath {
  const m = citation.match(
    /^(Cal\. Ins\. Code|10 CCR) §\s(\S+?)((?:\([^)]+\))*)$/,
  )
  if (!m) throw new Error(`Unparseable citation: ${JSON.stringify(citation)}`)
  const instrument: Instrument =
    m[1] === 'Cal. Ins. Code' ? 'Ins. Code' : '10 CCR'
  const subsectionPath = m[3]
    ? [...m[3].matchAll(/\(([^)]+)\)/g)].map((x) => x[1])
    : []
  return { jurisdiction: 'CA', instrument, section: m[2], subsectionPath }
}

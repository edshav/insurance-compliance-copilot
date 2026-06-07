import { formatCitation } from '#/shared'
import type { CitationPath } from '#/shared'

/**
 * Render the D13 contextual prefix: a self-locating header prepended to a chunk
 * before embedding. Format: "{section citation} — {heading}; subsection {(a)(1)…}:".
 * The heading clause is dropped when there is no heading; the subsection clause is
 * dropped when the path has no subsections (the anchor is the section root).
 */
export function renderContextPrefix(
  path: CitationPath,
  heading: string | undefined,
): string {
  const sectionCitation = formatCitation({ ...path, subsectionPath: [] })
  const head = heading ? `${sectionCitation} — ${heading}` : sectionCitation
  if (path.subsectionPath.length === 0) return `${head}:`
  const subs = path.subsectionPath.map((s) => `(${s})`).join('')
  return `${head}; subsection ${subs}:`
}

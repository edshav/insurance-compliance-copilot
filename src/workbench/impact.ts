// src/workbench/impact.ts
import { formatCitation } from '#/shared'
import type { CitationPath } from '#/shared'
import type { ComplianceRegister } from '#/artifact'
import type { ImpactMatch, ImpactRow } from './types'

/** a is a (non-strict) prefix of b. */
function isPrefix(a: string[], b: string[]): boolean {
  return a.length <= b.length && a.every((seg, i) => seg === b[i])
}

/** The spec's bidirectional citation-prefix rule: same instrument + section,
 *  and one subsectionPath is a prefix of the other. Null = no overlap. */
function precisionOf(
  claim: CitationPath,
  controlling: CitationPath,
): ImpactMatch['precision'] | null {
  if (claim.jurisdiction !== controlling.jurisdiction) return null
  if (claim.instrument !== controlling.instrument) return null
  if (claim.section !== controlling.section) return null
  if (claim.subsectionPath.length === controlling.subsectionPath.length) {
    return isPrefix(claim.subsectionPath, controlling.subsectionPath)
      ? 'exact'
      : null
  }
  if (claim.subsectionPath.length > controlling.subsectionPath.length) {
    return isPrefix(controlling.subsectionPath, claim.subsectionPath)
      ? 'claim-narrower'
      : null
  }
  return isPrefix(claim.subsectionPath, controlling.subsectionPath)
    ? 'claim-broader'
    : null
}

const STATUS_ORDER = { conflict: 0, not_assessed: 1, conforms: 2 } as const

/**
 * The impact view's matcher: which register rows (SOP clauses) are controlled
 * by law the answer cited. Pure. Conflict rows sort first so the workbench
 * leads with what needs attention; non-matching rows are excluded (the panel
 * renders an explicit empty state instead).
 */
export function matchImpact(
  claimCitations: CitationPath[],
  register: ComplianceRegister,
): ImpactRow[] {
  const rows: ImpactRow[] = []
  for (const row of register.rows) {
    const matches: ImpactMatch[] = []
    for (const claim of claimCitations) {
      for (const controlling of row.controllingCitations) {
        const precision = precisionOf(claim, controlling)
        if (precision) {
          matches.push({
            claimCitation: formatCitation(claim),
            controllingCitation: formatCitation(controlling),
            precision,
          })
        }
      }
    }
    if (matches.length > 0) {
      rows.push({
        rowId: row.id,
        clauseRef: row.clauseRef,
        clauseText: row.clauseText,
        status: row.status,
        matches,
      })
    }
  }
  rows.sort(
    (a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] ||
      a.clauseRef.localeCompare(b.clauseRef),
  )
  return rows
}

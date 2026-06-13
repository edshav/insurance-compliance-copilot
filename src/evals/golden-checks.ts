import { formatCitation, parseCitation } from '#/shared'
import { ENACTED_TEXT } from './schema'
import type { GoldenItem, NoAnswerItem } from './schema'

// Coverage-policy thresholds (spec §"Coverage policy"). Sized for ~28–30 items;
// fractions hold if the target moves.
export const COVERAGE = {
  maxSectionShare: 1 / 3, // no single top-level section > 1/3 of the answerable set
  minMultiSection: 6, // the loop/cross-reference path needs representation
  minReportBackedShare: 0.6, // bounds the enacted-text fallback (D12 authority)
  // The claims-handling spine — each must appear in >=1 answerable item.
  coreSpine: [
    '10 CCR § 2695.3',
    '10 CCR § 2695.5',
    '10 CCR § 2695.7',
    '10 CCR § 2695.12',
    'Cal. Ins. Code § 790.03',
  ] as const,
} as const

/**
 * A citation reduced to its section level (subsections stripped), via the
 * canonical citation model so the eval gate and the corpus agree on what a
 * "section" is. Throws (fail-loud) on a citation that doesn't parse, rather
 * than silently bucketing a malformed string into a phantom section.
 */
export function sectionKey(citation: string): string {
  return formatCitation({ ...parseCitation(citation), subsectionPath: [] })
}

/** The distinct top-level sections an item touches (via its requiredCitations). */
function itemSections(item: GoldenItem): Set<string> {
  return new Set(item.requiredCitations.map(sectionKey))
}

/** Every requiredCitation must resolve to a real section of the enacted corpus. */
export function corpusCoverageViolations(
  golden: GoldenItem[],
  corpusCitations: Set<string>,
): string[] {
  const out: string[] = []
  for (const item of golden) {
    for (const c of item.requiredCitations) {
      if (!corpusCitations.has(c)) {
        out.push(
          `${item.id}: requiredCitation "${c}" is not in the enacted corpus`,
        )
      }
    }
  }
  return out
}

/** Ids are unique within and across both files. */
export function idUniquenessViolations(
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const { id } of [...golden, ...noAnswer]) {
    if (seen.has(id)) out.push(`duplicate id "${id}"`)
    seen.add(id)
  }
  return out
}

/** No question text appears in both the answerable and the no-answer set. */
export function crossSetQuestionViolations(
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
): string[] {
  const answerable = new Set(golden.map((g) => g.question.trim()))
  return noAnswer
    .filter((na) => answerable.has(na.question.trim()))
    .map((na) => `question appears in both sets: "${na.question}"`)
}

/** Every regressionOf points at a real captured trace id. */
export function regressionRefViolations(
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
  traceIds: Set<string>,
): string[] {
  const out: string[] = []
  for (const item of [...golden, ...noAnswer]) {
    if (item.regressionOf && !traceIds.has(item.regressionOf)) {
      out.push(
        `${item.id}: regressionOf "${item.regressionOf}" is not a captured trace id`,
      )
    }
  }
  return out
}

/**
 * Every provenance.report is a known source id (or the ENACTED_TEXT literal),
 * across BOTH sets — a no-answer item may cite an exam source for its refusal
 * rationale, and a dangling ref there must be caught too (the report field is
 * optional on the no-answer schema, so it's only checked when present).
 */
export function provenanceRefViolations(
  golden: GoldenItem[],
  noAnswer: NoAnswerItem[],
  sourceIds: Set<string>,
): string[] {
  const out: string[] = []
  const reports: Array<{ id: string; report: string | undefined }> = [
    ...golden.map((g) => ({ id: g.id, report: g.provenance.report })),
    ...noAnswer.map((na) => ({ id: na.id, report: na.provenance?.report })),
  ]
  for (const { id, report } of reports) {
    if (report && report !== ENACTED_TEXT && !sourceIds.has(report)) {
      out.push(`${id}: provenance.report "${report}" is not in sources.json`)
    }
  }
  return out
}

/** The structurally-checkable coverage-policy caps. */
export function coveragePolicyViolations(golden: GoldenItem[]): string[] {
  const out: string[] = []
  const total = golden.length

  // Section-spread: no top-level section supplies more than maxSectionShare of
  // the set's citation-touches. The denominator is total (item, distinct-section)
  // touches — not item count — so multi-section items (which legitimately touch
  // several spine sections) don't make the cap structurally unsatisfiable.
  const sectionCounts = new Map<string, number>()
  for (const item of golden) {
    for (const s of itemSections(item)) {
      sectionCounts.set(s, (sectionCounts.get(s) ?? 0) + 1)
    }
  }
  const totalTouches = [...sectionCounts.values()].reduce((a, b) => a + b, 0)
  const cap = COVERAGE.maxSectionShare * totalTouches
  for (const [section, count] of sectionCounts) {
    if (count > cap) {
      out.push(
        `section "${section}" has ${count}/${totalTouches} citation-touches, over the ${Math.round(
          COVERAGE.maxSectionShare * 100,
        )}% share cap`,
      )
    }
  }

  // Core-spine: each spine section appears in at least one item.
  for (const spine of COVERAGE.coreSpine) {
    if (!sectionCounts.has(spine)) {
      out.push(`core-spine section "${spine}" is not covered by any item`)
    }
  }

  // Multi-section floor.
  const multi = golden.filter((g) => g.category === 'multi-section').length
  if (multi < COVERAGE.minMultiSection) {
    out.push(
      `only ${multi} multi-section items, need >= ${COVERAGE.minMultiSection}`,
    )
  }

  // Report-backed floor.
  const reportBacked = golden.filter(
    (g) => g.provenance.report !== ENACTED_TEXT,
  ).length
  if (total > 0 && reportBacked / total < COVERAGE.minReportBackedShare) {
    out.push(
      `report-backed share ${reportBacked}/${total} is below the ${Math.round(
        COVERAGE.minReportBackedShare * 100,
      )}% floor`,
    )
  }

  return out
}

// src/retrieval/loop/router.ts

/** Whether a query takes the cheap path or escalates to the agentic loop. */
export type Complexity = 'cheap' | 'complex'

/** The routing verdict + the named signals that fired — for the demo cost story,
 *  debuggability, and a future OTel router-span attribute (M3). */
export type RouteDecision = { complexity: Complexity; signals: string[] }

/** Section/citation tokens like "790.03", "2695.7", "2695.12". The subsection
 *  tail ("(e)(1)") is ignored, so two references to the same section count once. */
const SECTION_TOKEN = /\b\d{3,4}\.\d{1,3}\b/g
/** Phrases that explicitly point at another provision — the loop's job (D13). */
const CROSS_REFERENCE =
  /\b(?:as defined in|pursuant to|subject to|referenced in)\b/i
/** Comparison / conflict framing — inherently multi-target. */
const COMPARISON =
  /\b(?:compare|comparison|versus|differ|difference|conflict|consistent with|contradict|reconcile)\b/i

/**
 * Pre-retrieval query-complexity gate (D3). Pure, deterministic, no I/O.
 * Single-clause / single-entity lookups match no signal → cheap path; any signal
 * → the full agentic loop. Deliberately high-precision: a bare conjunction
 * ("and") is NOT a signal — it would over-route common questions and defeat the
 * cost gate. The signal set is D5-tunable; a trained classifier can replace this
 * behind the identical signature once real query traces exist.
 */
export function classifyComplexity(query: string): RouteDecision {
  const signals: string[] = []
  const sections = new Set(query.match(SECTION_TOKEN) ?? [])
  if (sections.size >= 2) signals.push('multiple-sections')
  if (CROSS_REFERENCE.test(query)) signals.push('cross-reference')
  if (COMPARISON.test(query)) signals.push('comparison')
  return { complexity: signals.length > 0 ? 'complex' : 'cheap', signals }
}

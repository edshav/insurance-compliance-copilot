// src/retrieval/generate/generate.ts
import { withSpan } from '#/observability'
import type { FusedHit } from '../retrieve/rrf'
import type { StepEmitter } from '../events'
import { verifyClaims } from './verify'
import { DEFAULT_GENERATE_PARAMS } from './types'
import type {
  CitedPassage,
  GenerateParams,
  Generator,
  GroundedAnswer,
} from './types'

export type GenerateDeps = { generator: Generator }

/** Project ranked hits to the flat passage contract the generator and the loop
 *  reasoner both consume. Caller slices to its own passage budget first. */
export function toCitedPassages(hits: FusedHit[]): CitedPassage[] {
  return hits.map((h) => ({
    chunkId: h.chunk.chunkId,
    citation: h.chunk.citation,
    heading: h.chunk.heading,
    text: h.chunk.body,
    rerankScore: h.rerankScore,
    sourceUrl: h.chunk.source.url,
  }))
}

/**
 * Cheap-path generation (D3/D11): given the query + ranked hits, produce a
 * grounded, per-claim-cited answer or a refusal. Three-layer refuse guard:
 *   (1) pre-gate: no retrieval / below relevance floor (no LLM spend),
 *   (2) model-instructed refusal,
 *   (3) deterministic per-claim verification with drop-and-keep.
 * Operational failures (network/parse) throw from the Generator — they are NOT
 * refusals, keeping the refusal eval set uncontaminated.
 *
 * Scope of the guard: verification proves each `quote` is verbatim-present in
 * its cited passage. It does NOT prove the claim's `text` (the model-authored
 * sentence surfaced in `answer`) is entailed BY that quote — `text` is shown
 * with a real citation a reader can spot-check, but text↔quote entailment is
 * scored at the M3 citation-span / faithfulness eval layer, not here.
 */
export async function generateAnswer(
  query: string,
  hits: FusedHit[],
  deps: GenerateDeps,
  params?: Partial<GenerateParams>,
  onStep?: StepEmitter,
): Promise<GroundedAnswer> {
  const p = { ...DEFAULT_GENERATE_PARAMS, ...params }

  // Layer 1 — pre-generation gate (no LLM spend). No `generate` emit here: the
  // model never ran, so "Generating…" would be false progress.
  if (hits.length === 0) return { kind: 'refused', reason: 'no_retrieval' }
  if (p.relevanceFloor !== undefined) {
    const topScore = Math.max(...hits.map((h) => h.rerankScore))
    // `!(topScore >= floor)` rather than `topScore < floor`: both NaN<x and
    // NaN>=x are false, so this form treats a NaN score as failing the floor
    // (refuse) instead of silently slipping through the gate.
    if (!(topScore >= p.relevanceFloor)) {
      return { kind: 'refused', reason: 'below_relevance_floor' }
    }
  }

  const passages = toCitedPassages(hits.slice(0, p.contextTopN))
  // The long-pole LLM call begins now — emit the START marker so the UI can show
  // "Generating…" during the wait (the only step worth a live in-progress signal).
  onStep?.({ type: 'generate' })
  const raw = await deps.generator.generate({ query, passages })

  // Layer 2 — model-instructed refusal. The model ran (generate already emitted)
  // but produced no claims, so there is nothing to verify — no `verify` emit.
  if (raw.refused)
    return { kind: 'refused', reason: 'model_refused', detail: raw.reason }

  // Layer 3 — deterministic verification + drop-and-keep.
  const claims = await withSpan('verify_claims', async (span) => {
    const kept = verifyClaims(raw.claims, passages, p.minQuoteChars)
    span.setAttribute('verify.claims_in', raw.claims.length)
    span.setAttribute('verify.claims_kept', kept.length)
    span.setAttribute('verify.claims_dropped', raw.claims.length - kept.length)
    return kept
  })
  onStep?.({
    type: 'verify',
    kept: claims.length,
    dropped: raw.claims.length - claims.length,
  })
  if (claims.length === 0)
    return { kind: 'refused', reason: 'no_verified_claims' }

  return {
    kind: 'answered',
    answer: claims.map((c) => c.text).join(' '),
    claims,
  }
}

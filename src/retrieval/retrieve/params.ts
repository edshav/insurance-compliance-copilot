/**
 * Retrieval tuning knobs. DEFER:D5 — set from error-analysis on the CA corpus
 * (D5), not guessed up front. The values below are defensible placeholders,
 * like the embed slice's provisional vector(1024). One file = one tuning site.
 */
export type RetrieveParams = {
  denseK: number // candidates pulled from the dense arm
  sparseK: number // candidates pulled from the sparse arm
  rrfK: number // RRF rank-discount constant (conventional default 60)
  rerankTopN: number // fused candidates fed to the reranker (cap)
  finalK: number // hits returned to the caller
}

export const DEFAULT_PARAMS: RetrieveParams = {
  denseK: 20,
  sparseK: 20,
  rrfK: 60,
  rerankTopN: 20,
  finalK: 8,
}

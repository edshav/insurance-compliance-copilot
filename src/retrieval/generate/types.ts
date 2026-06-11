// src/retrieval/generate/types.ts

/** One retrieved passage projected for generation + verification. `text` is the
 *  chunk body — what the model quotes from and what verification matches against.
 *  `sourceUrl` is display provenance (the official source the chunk was ingested
 *  from); the generator prompt never reads it. */
export type CitedPassage = {
  chunkId: string
  citation: string
  heading: string | null
  text: string
  rerankScore: number
  sourceUrl: string
}

/** Input the orchestrator hands the Generator. */
export type GenerationContext = {
  query: string
  passages: CitedPassage[]
}

/** A claim exactly as the model asserts it — UNVERIFIED. */
export type RawClaim = { text: string; citation: string; quote: string }

/** Raw Generator output — UNVERIFIED. */
export type RawGeneration =
  | { refused: false; claims: RawClaim[] }
  | { refused: true; reason: string }

/** The swappable LLM adapter. The only non-deterministic part of the slice. */
export interface Generator {
  readonly id: string
  generate(ctx: GenerationContext): Promise<RawGeneration>
}

/** A claim after the deterministic guard. `citation`/`chunkId` are derived from
 *  the passage where `quote` was located, not trusted from the model. */
export type GroundedClaim = {
  text: string
  citation: string
  quote: string
  chunkId: string
}

export type RefusalReason =
  | 'no_retrieval'
  | 'below_relevance_floor'
  | 'model_refused'
  | 'no_verified_claims'

/** Final product. */
export type GroundedAnswer =
  | { kind: 'answered'; answer: string; claims: GroundedClaim[] }
  | { kind: 'refused'; reason: RefusalReason; detail?: string }

export type GenerateParams = {
  /** Min top rerankScore to attempt generation. PLACEHOLDER — D5-tunable.
   *  When undefined (the default) the score gate is OFF; only empty retrieval
   *  refuses pre-LLM. Deliberately uncalibrated: the real reranker
   *  (@cf/baai/bge-reranker-base) emits raw cross-encoder logits that are
   *  routinely negative, so a literal 0 would refuse valid top hits. Calibrate
   *  to a measured value in D5 error-analysis. */
  relevanceFloor?: number
  /** How many ranked hits to pass as passages. */
  contextTopN: number
  /** Min normalized quote length (chars) to count as support. */
  minQuoteChars: number
}

export const DEFAULT_GENERATE_PARAMS: GenerateParams = {
  contextTopN: 8,
  minQuoteChars: 12,
}

// src/retrieval/loop/params.ts

export type LoopParams = {
  /** Hard cap on retrieve rounds in the complex path. Placeholder — D5-tunable;
   *  conservative within D3's "3-10x cost" envelope. */
  maxIterations: number
  /** Max accumulated hits handed to assess()/generate(). Mirrors generate's
   *  contextTopN so the loop and the generator see the same passage budget. */
  contextCap: number
}

export const DEFAULT_LOOP_PARAMS: LoopParams = {
  maxIterations: 3,
  contextCap: 8,
}

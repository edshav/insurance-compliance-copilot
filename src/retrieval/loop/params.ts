// src/retrieval/loop/params.ts
import { DEFAULT_GENERATE_PARAMS } from '../generate/types'

export type LoopParams = {
  /** Hard cap on retrieve rounds in the complex path. Placeholder — D5-tunable;
   *  conservative within D3's "3-10x cost" envelope. */
  maxIterations: number
  /** Max accumulated hits handed to assess()/generate(). Single-sourced from
   *  generate's contextTopN so the loop and the generator see the same passage
   *  budget — they can't drift when one is tuned. */
  contextCap: number
}

export const DEFAULT_LOOP_PARAMS: LoopParams = {
  maxIterations: 3,
  contextCap: DEFAULT_GENERATE_PARAMS.contextTopN,
}

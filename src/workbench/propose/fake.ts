// src/workbench/propose/fake.ts
import type { DiffProposer, ProposeContext, RawProposal } from './types'

export type FakeProposeMode = 'happy' | 'unchanged'

/**
 * Deterministic, credential-free DiffProposer (FAKE_AI=1 / tests). No
 * reasoning: 'happy' swaps the clause's first number for the law passage's
 * first number when they differ (the seeded ack-timeline row demos
 * "20 calendar days" → "15"), else appends an explicit conformance reference;
 * 'unchanged' echoes the clause to exercise the unchanged guard.
 */
export class FakeDiffProposer implements DiffProposer {
  readonly id = 'fake-diff-proposer'
  private readonly mode: FakeProposeMode

  constructor(opts: { mode?: FakeProposeMode } = {}) {
    this.mode = opts.mode ?? 'happy'
  }

  async propose(ctx: ProposeContext): Promise<RawProposal> {
    if (this.mode === 'unchanged') {
      return {
        revisedClauseText: ctx.clauseText,
        rationale: 'fake: no change proposed',
      }
    }
    const top = ctx.passages[0]
    if (!top) {
      // No evidence — echo the clause; the unchanged guard turns this into a
      // first-class no_proposal (the route 422s earlier anyway).
      return {
        revisedClauseText: ctx.clauseText,
        rationale: 'fake: no passages provided',
      }
    }
    // Match a number immediately before a time unit so cross-references like
    // '2695.7(b)(4)' are skipped — section numbers precede a period, not 'days'.
    const timeNumRe = /\b(\d+)\)?\s+(?:calendar\s+)?days?\b/i
    const lawNum = top.text.match(timeNumRe)?.[1]
    const clauseNum = ctx.clauseText.match(timeNumRe)?.[1]
    if (lawNum && clauseNum && lawNum !== clauseNum) {
      return {
        revisedClauseText: ctx.clauseText.replace(clauseNum, lawNum),
        rationale: `Aligned the numeric requirement with ${top.citation}: ${clauseNum} → ${lawNum}.`,
      }
    }
    return {
      revisedClauseText: `${ctx.clauseText} This clause is administered as required by ${top.citation}.`,
      rationale: `Added an explicit conformance reference to ${top.citation}.`,
    }
  }
}

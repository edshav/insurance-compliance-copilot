// src/retrieval/loop/reasoner/fake.ts
import type { CitedPassage } from '../../generate/types'
import type { LoopPlan, LoopReasoner, SufficiencyVerdict } from './types'

export type FakeReasonerMode =
  | 'alwaysSufficient'
  | 'needsFollowup'
  | 'decompose'

/**
 * Deterministic, credential-free LoopReasoner for CI/tests — the cred-free analog
 * of FakeGenerator. It performs NO reasoning; each mode drives one loop branch:
 *  - alwaysSufficient: plan echoes the query; assess is immediately sufficient.
 *  - decompose:        plan splits on " and " into sub-queries (multi-clause).
 *  - needsFollowup:    assess is insufficient on the FIRST call (one follow-up),
 *                      then sufficient — so the loop runs exactly one extra round.
 */
export class FakeLoopReasoner implements LoopReasoner {
  readonly id = 'fake-reasoner'
  private readonly mode: FakeReasonerMode
  private assessCalls = 0

  constructor(opts: { mode?: FakeReasonerMode } = {}) {
    this.mode = opts.mode ?? 'alwaysSufficient'
  }

  async plan(query: string): Promise<LoopPlan> {
    if (this.mode === 'decompose') {
      const parts = query
        .split(/\s+and\s+/i)
        .map((s) => s.trim())
        .filter(Boolean)
      return { queries: parts.length > 1 ? parts : [query] }
    }
    return { queries: [query] }
  }

  async assess(
    _query: string,
    _passages: CitedPassage[],
  ): Promise<SufficiencyVerdict> {
    if (this.mode === 'needsFollowup') {
      this.assessCalls += 1
      if (this.assessCalls === 1) {
        return { sufficient: false, followups: ['follow-up query'] }
      }
    }
    return { sufficient: true, followups: [] }
  }
}

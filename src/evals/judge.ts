// src/evals/judge.ts
// The narrow LLM-judge seam (spec §D). Entailment ONLY — no scores, no
// chain-of-thought — so the fake is trivial and the real Gemini grader (next
// slice) is a drop-in. The scorer synthesizes any human-readable reason.

export interface Judge {
  readonly id: string
  entails(input: { claim: string; evidence: string }): Promise<boolean>
}

/** Salient tokens: lower-cased alphanumeric runs of length >= 4. */
function salientTokens(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []) as string[]
}

/**
 * Deterministic stand-in for the real judge. Default rule: the claim is entailed
 * when at least half of its salient tokens appear in the evidence. An optional
 * verdict map (keyed `claim evidence`) overrides the rule for fixtures.
 */
export class FakeJudge implements Judge {
  readonly id = 'fake-judge'
  constructor(private readonly verdicts?: Map<string, boolean>) {}

  async entails(input: { claim: string; evidence: string }): Promise<boolean> {
    const key = `${input.claim} ${input.evidence}`
    const override = this.verdicts?.get(key)
    if (override !== undefined) return override

    const tokens = salientTokens(input.claim)
    if (tokens.length === 0) return true
    const evidence = input.evidence.toLowerCase()
    const hits = tokens.filter((t) => evidence.includes(t)).length
    return hits / tokens.length >= 0.5
  }
}

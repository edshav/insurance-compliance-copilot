import { describe, expect, it } from 'vitest'
import { FakeJudge } from './judge'

describe('FakeJudge', () => {
  it("entails when the claim's salient tokens appear in the evidence", async () => {
    const j = new FakeJudge()
    expect(
      await j.entails({
        claim: 'The insurer must acknowledge within fifteen calendar days.',
        evidence:
          'shall acknowledge receipt of the claim within fifteen calendar days',
      }),
    ).toBe(true)
  })

  it('does not entail when salient tokens are absent', async () => {
    const j = new FakeJudge()
    expect(
      await j.entails({
        claim: 'Acknowledgement is required within forty calendar days.',
        evidence: 'the policy defines the insured vehicle and its coverages',
      }),
    ).toBe(false)
  })

  it('honors an injected verdict override', async () => {
    const j = new FakeJudge(new Map([['c e', false]]))
    expect(await j.entails({ claim: 'c', evidence: 'e' })).toBe(false)
  })
})

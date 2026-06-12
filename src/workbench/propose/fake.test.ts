import { describe, expect, it } from 'vitest'
import { FakeDiffProposer } from './fake'
import type { ProposeContext } from './types'

const passage = (text: string) => ({
  chunkId: 'c1',
  citation: '10 CCR § 2695.5(e)(1)',
  heading: null,
  text,
  sourceUrl: 'https://law.test/c1',
})

const ctxWith = (clauseText: string, lawText: string): ProposeContext => ({
  clauseRef: '§1.2 Claim acknowledgement',
  clauseText,
  passages: [passage(lawText)],
})

describe('FakeDiffProposer', () => {
  it('swaps the clause number for the law number (the demo fix)', async () => {
    const out = await new FakeDiffProposer().propose(
      ctxWith(
        'We acknowledge receipt of a claim within 20 calendar days of notice.',
        'in no event more than fifteen (15) calendar days later',
      ),
    )
    expect(out.revisedClauseText).toBe(
      'We acknowledge receipt of a claim within 15 calendar days of notice.',
    )
    expect(out.rationale).toContain('10 CCR § 2695.5(e)(1)')
  })

  it('appends a conformance reference when there is no number to swap', async () => {
    const out = await new FakeDiffProposer().propose(
      ctxWith(
        'Denial letters cite the policy provision the denial relies upon.',
        'the basis for denial shall reference specific policy provisions',
      ),
    )
    expect(out.revisedClauseText).toContain(
      'Denial letters cite the policy provision',
    )
    expect(out.revisedClauseText).toContain('10 CCR § 2695.5(e)(1)')
    expect(out.revisedClauseText).not.toBe(
      'Denial letters cite the policy provision the denial relies upon.',
    )
  })

  it('appends rather than swapping when the numbers already agree', async () => {
    const out = await new FakeDiffProposer().propose(
      ctxWith(
        'We respond within 15 calendar days.',
        'no more than fifteen (15) calendar days',
      ),
    )
    expect(out.revisedClauseText).toContain(
      'We respond within 15 calendar days.',
    )
    expect(out.revisedClauseText).toContain('10 CCR § 2695.5(e)(1)')
  })

  it('mode "unchanged" echoes the clause (exercises the unchanged guard)', async () => {
    const out = await new FakeDiffProposer({ mode: 'unchanged' }).propose(
      ctxWith('We acknowledge within 20 days.', 'fifteen (15) days'),
    )
    expect(out.revisedClauseText).toBe('We acknowledge within 20 days.')
  })

  it('is deterministic', async () => {
    const ctx = ctxWith('within 20 days', 'fifteen (15) days')
    const p = new FakeDiffProposer()
    expect(await p.propose(ctx)).toEqual(await p.propose(ctx))
  })
})

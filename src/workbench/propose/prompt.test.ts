import { describe, expect, it } from 'vitest'
import { buildProposeMessages, parseProposal } from './prompt'
import type { ProposeContext } from './types'

const ctx: ProposeContext = {
  clauseRef: '§1.2 Claim acknowledgement',
  clauseText:
    'We acknowledge receipt of a claim within 20 calendar days of notice.',
  passages: [
    {
      chunkId: 'c1',
      citation: '10 CCR § 2695.5(e)(1)',
      heading: 'Duties Upon Receipt of Communications',
      text: 'Upon receiving notice of claim, every insurer shall immediately, but in no event more than fifteen (15) calendar days later, acknowledge receipt.',
      sourceUrl: 'https://law.test/2695.5',
    },
  ],
}

describe('buildProposeMessages', () => {
  it('frames the task in the system message and carries clause + law in the user message', () => {
    const messages = buildProposeMessages(ctx)
    expect(messages[0].role).toBe('system')
    expect(messages[0].content).toContain('JSON')
    expect(messages[1].role).toBe('user')
    expect(messages[1].content).toContain(ctx.clauseRef)
    expect(messages[1].content).toContain(ctx.clauseText)
    expect(messages[1].content).toContain('10 CCR § 2695.5(e)(1)')
    expect(messages[1].content).toContain('fifteen (15) calendar days')
  })
})

describe('parseProposal', () => {
  const proposal = {
    revisedClauseText:
      'We acknowledge receipt of a claim within 15 calendar days of notice.',
    rationale: '10 CCR § 2695.5(e)(1) allows at most 15 calendar days.',
  }

  it('parses a bare structured response', () => {
    expect(parseProposal({ response: proposal })).toEqual(proposal)
  })

  it('parses a wrapped result.response', () => {
    expect(parseProposal({ result: { response: proposal } })).toEqual(proposal)
  })

  it('parses a JSON-string response', () => {
    expect(parseProposal({ response: JSON.stringify(proposal) })).toEqual(
      proposal,
    )
  })

  it('throws when the response has no content', () => {
    expect(() => parseProposal({})).toThrow(/no content/)
  })

  it('throws on a malformed shape', () => {
    expect(() => parseProposal({ response: { revised: 'x' } })).toThrow()
  })

  it('accepts an empty revised text (content checks are the guards’ job)', () => {
    expect(
      parseProposal({ response: { revisedClauseText: '', rationale: 'r' } }),
    ).toEqual({ revisedClauseText: '', rationale: 'r' })
  })
})

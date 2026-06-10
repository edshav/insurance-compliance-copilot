import { describe, expect, it } from 'vitest'
import { classifyComplexity } from './router'

describe('classifyComplexity', () => {
  it('routes a single-clause lookup to the cheap path with no signals', () => {
    expect(
      classifyComplexity('When must an insurer acknowledge a claim?'),
    ).toEqual({ complexity: 'cheap', signals: [] })
  })

  it('treats one section reference (with subsection) as cheap', () => {
    expect(classifyComplexity('What does 2695.5(e)(1) require?')).toEqual({
      complexity: 'cheap',
      signals: [],
    })
  })

  it('does not treat a bare conjunction as complex', () => {
    expect(
      classifyComplexity('Must the insurer acknowledge and respond?'),
    ).toEqual({ complexity: 'cheap', signals: [] })
  })

  it('counts repeated references to the same section once (cheap)', () => {
    expect(classifyComplexity('Explain 2695.7 and 2695.7(b).').complexity).toBe(
      'cheap',
    )
  })

  it('flags two distinct section references as complex', () => {
    const r = classifyComplexity('How do 2695.5 and 2695.7 differ?')
    expect(r.complexity).toBe('complex')
    expect(r.signals).toContain('multiple-sections')
    expect(r.signals).toContain('comparison')
  })

  it('flags a cross-reference phrase as complex', () => {
    expect(
      classifyComplexity('What is a claimant as defined in Section 2695.2?'),
    ).toEqual({ complexity: 'complex', signals: ['cross-reference'] })
  })

  it('flags comparison framing as complex', () => {
    expect(
      classifyComplexity('Does our SOP conflict with the settlement rule?'),
    ).toEqual({ complexity: 'complex', signals: ['comparison'] })
  })
})

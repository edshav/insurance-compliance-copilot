import { describe, expect, it } from 'vitest'
import { extractFindingLines } from './mine-reports'

describe('extractFindingLines', () => {
  it('keeps lines citing our corpus sections and drops the rest', () => {
    const text = [
      'The Company failed to acknowledge receipt in 15 days, in violation of CCR Section 2695.5(e)(1).',
      'This is unrelated boilerplate about the examination scope.',
      'Alleged violation of CIC § 790.03(h)(3).',
      'A rating finding under CCR 2360.0 — out of our corpus.',
    ].join('\n')
    const lines = extractFindingLines(text)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('2695.5(e)(1)')
    expect(lines[1]).toContain('790.03(h)(3)')
  })

  it('collapses internal whitespace', () => {
    expect(extractFindingLines('CCR   2695.7(b)   accept   or   deny')[0]).toBe(
      'CCR 2695.7(b) accept or deny',
    )
  })
})

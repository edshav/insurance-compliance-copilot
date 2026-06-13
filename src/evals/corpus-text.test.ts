import { describe, expect, it } from 'vitest'
import { loadCorpusText } from './load'

describe('loadCorpusText', () => {
  const text = loadCorpusText()

  it('maps a known leaf subsection citation to its own enacted text', () => {
    // 2695.5(e)(1) is the acknowledgement obligation; the 15-day window is
    // stated at the parent (e) chapeau, so this leaf's OWN text is the
    // "acknowledge receipt" duty — proves leaf subsections are individually keyed.
    const ack = text.get('10 CCR § 2695.5(e)(1)')
    expect(ack).toBeTruthy()
    expect(ack!.toLowerCase()).toContain('acknowledge')
  })

  it("a section entry includes its descendants' text (subtree concatenation)", () => {
    const section = text.get('10 CCR § 2695.5')
    const sub = text.get('10 CCR § 2695.5(b)')
    expect(section).toBeTruthy()
    expect(sub).toBeTruthy()
    // The subsection's text is contained in the section's concatenated subtree.
    expect(section!).toContain(sub!.slice(0, 40))
  })
})

import { describe, expect, it } from 'vitest'
import type { GoldenItem, NoAnswerItem } from './schema'
import {
  corpusCoverageViolations,
  coveragePolicyViolations,
  crossSetQuestionViolations,
  idUniquenessViolations,
  provenanceRefViolations,
  regressionRefViolations,
  sectionKey,
} from './golden-checks'

const g = (over: Partial<GoldenItem> = {}): GoldenItem => ({
  id: 'g-x',
  question: 'q?',
  expectedBehavior: 'answer',
  referenceAnswer: 'a',
  requiredCitations: ['10 CCR § 2695.5(e)(1)'],
  category: 'single-section',
  provenance: { report: 'mcr-1', enactedText: ['10 CCR § 2695.5(e)(1)'] },
  ...over,
})

const na = (over: Partial<NoAnswerItem> = {}): NoAnswerItem => ({
  id: 'na-x',
  question: 'q-na?',
  expectedBehavior: 'refuse',
  refusalRationale: 'r',
  outOfScopeKind: 'federal',
  ...over,
})

describe('sectionKey', () => {
  it('strips parenthetical subsections to the section level', () => {
    expect(sectionKey('10 CCR § 2695.5(e)(1)')).toBe('10 CCR § 2695.5')
    expect(sectionKey('Cal. Ins. Code § 790.03(h)(13)')).toBe(
      'Cal. Ins. Code § 790.03',
    )
    expect(sectionKey('10 CCR § 2695.12')).toBe('10 CCR § 2695.12')
  })
})

describe('corpusCoverageViolations', () => {
  const corpus = new Set(['10 CCR § 2695.5(e)(1)', '10 CCR § 2695.7(b)'])
  it('passes when every requiredCitation is in the corpus', () => {
    expect(corpusCoverageViolations([g()], corpus)).toEqual([])
  })
  it('flags a citation absent from the corpus', () => {
    const v = corpusCoverageViolations(
      [g({ requiredCitations: ['10 CCR § 9999'] })],
      corpus,
    )
    expect(v).toHaveLength(1)
  })
})

describe('idUniquenessViolations', () => {
  it('flags a duplicate id across both sets', () => {
    const v = idUniquenessViolations([g({ id: 'dup' })], [na({ id: 'dup' })])
    expect(v).toHaveLength(1)
  })
  it('passes with distinct ids', () => {
    expect(idUniquenessViolations([g({ id: 'a' })], [na({ id: 'b' })])).toEqual(
      [],
    )
  })
})

describe('crossSetQuestionViolations', () => {
  it('flags the same question text in both sets', () => {
    const v = crossSetQuestionViolations(
      [g({ question: 'same?' })],
      [na({ question: 'same?' })],
    )
    expect(v).toHaveLength(1)
  })
})

describe('regressionRefViolations', () => {
  const ids = new Set(['q-ack-timeline'])
  it('passes when regressionOf exists', () => {
    expect(
      regressionRefViolations([g({ regressionOf: 'q-ack-timeline' })], [], ids),
    ).toEqual([])
  })
  it('flags a dangling regressionOf', () => {
    expect(
      regressionRefViolations([g({ regressionOf: 'q-missing' })], [], ids),
    ).toHaveLength(1)
  })
})

describe('provenanceRefViolations', () => {
  const sourceIds = new Set(['mcr-1'])
  it('passes for a known report id and for enacted-text', () => {
    expect(
      provenanceRefViolations(
        [g({ provenance: { report: 'mcr-1', enactedText: ['x'] } })],
        [],
        sourceIds,
      ),
    ).toEqual([])
    expect(
      provenanceRefViolations(
        [g({ provenance: { report: 'enacted-text', enactedText: ['x'] } })],
        [],
        sourceIds,
      ),
    ).toEqual([])
  })
  it('flags an unknown report id', () => {
    expect(
      provenanceRefViolations(
        [g({ provenance: { report: 'ghost', enactedText: ['x'] } })],
        [],
        sourceIds,
      ),
    ).toHaveLength(1)
  })
  it('flags a no-answer item whose provenance.report is a ghost source', () => {
    expect(
      provenanceRefViolations(
        [],
        [na({ provenance: { report: 'ghost' } })],
        sourceIds,
      ),
    ).toHaveLength(1)
  })
  it('passes a no-answer item with a known report id or no provenance', () => {
    expect(
      provenanceRefViolations(
        [],
        [na({ provenance: { report: 'mcr-1' } }), na()],
        sourceIds,
      ),
    ).toEqual([])
  })
})

describe('coveragePolicyViolations', () => {
  // A healthy set: 6 multi-section items spanning the spine, all report-backed.
  const healthy: GoldenItem[] = [
    g({
      id: 'a',
      requiredCitations: ['10 CCR § 2695.3(a)'],
      category: 'single-section',
    }),
    g({
      id: 'b',
      requiredCitations: ['10 CCR § 2695.5(e)(1)'],
      category: 'single-section',
    }),
    g({
      id: 'c',
      requiredCitations: ['10 CCR § 2695.12(a)'],
      category: 'single-section',
    }),
    g({
      id: 'd',
      requiredCitations: ['Cal. Ins. Code § 790.03(h)(1)'],
      category: 'single-section',
    }),
    g({
      id: 'e',
      requiredCitations: ['10 CCR § 2695.7(b)', '10 CCR § 2695.5(b)'],
      category: 'multi-section',
    }),
    g({
      id: 'f',
      requiredCitations: [
        '10 CCR § 2695.7(h)',
        'Cal. Ins. Code § 790.03(h)(5)',
      ],
      category: 'multi-section',
    }),
    g({
      id: 'h',
      requiredCitations: ['10 CCR § 2695.7(c)(1)', '10 CCR § 2695.5(a)'],
      category: 'multi-section',
    }),
    g({
      id: 'i',
      requiredCitations: [
        '10 CCR § 2695.7(b)(1)',
        'Cal. Ins. Code § 790.03(h)(13)',
      ],
      category: 'multi-section',
    }),
    g({
      id: 'j',
      requiredCitations: ['10 CCR § 2695.5(e)(3)', '10 CCR § 2695.5(b)'],
      category: 'multi-section',
    }),
    g({
      id: 'k',
      requiredCitations: [
        '10 CCR § 2695.7(d)',
        'Cal. Ins. Code § 790.03(h)(3)',
      ],
      category: 'multi-section',
    }),
  ]
  it('passes a healthy set', () => {
    expect(coveragePolicyViolations(healthy)).toEqual([])
  })
  it('flags a missing core-spine section', () => {
    const noPenalties = healthy.filter(
      (x) =>
        !x.requiredCitations.some((c) => sectionKey(c) === '10 CCR § 2695.12'),
    )
    expect(
      coveragePolicyViolations(noPenalties).some((m) => m.includes('2695.12')),
    ).toBe(true)
  })
  it('flags too few multi-section items', () => {
    const fewMulti = healthy.map((x) => g({ ...x, category: 'single-section' }))
    expect(
      coveragePolicyViolations(fewMulti).some((m) =>
        m.includes('multi-section'),
      ),
    ).toBe(true)
  })
  it('flags a below-floor report-backed share', () => {
    const mostlyEnacted = healthy.map((x) =>
      g({
        ...x,
        provenance: {
          report: 'enacted-text',
          enactedText: x.requiredCitations,
        },
      }),
    )
    expect(
      coveragePolicyViolations(mostlyEnacted).some((m) =>
        m.includes('report-backed'),
      ),
    ).toBe(true)
  })
  it('flags section over-concentration', () => {
    const all7 = Array.from({ length: 9 }, (_, n) =>
      g({
        id: `s${n}`,
        requiredCitations: ['10 CCR § 2695.7(b)'],
        category: 'single-section',
      }),
    )
    expect(
      coveragePolicyViolations(all7).some((m) => m.includes('share')),
    ).toBe(true)
  })
})

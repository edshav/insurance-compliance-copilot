import { describe, expect, it } from 'vitest'
import { FakeJudge } from './judge'
import type { GoldenItem, GoldenOutput, NoAnswerItem } from './schema'
import type { EvalClaim } from './score'
import {
  canonicalCitation,
  classifyRefusal,
  isCitationWithin,
  scoreCitationAccuracy,
  scoreCitationSpan,
  scoreFactFaithfulness,
  scoreGoldenSet,
  scoreRetrieval,
  scoreSemanticFaithfulness,
} from './score'

describe('citation helpers', () => {
  it('canonicalizes spacing/format via the citation model', () => {
    expect(canonicalCitation('10 CCR § 2695.5(e)(1)')).toBe(
      '10 CCR § 2695.5(e)(1)',
    )
  })

  it('isCitationWithin: a descendant is within its ancestor, not vice-versa', () => {
    expect(
      isCitationWithin('10 CCR § 2695.5(e)(1)', '10 CCR § 2695.5(e)'),
    ).toBe(true)
    expect(
      isCitationWithin('10 CCR § 2695.5(e)', '10 CCR § 2695.5(e)(1)'),
    ).toBe(false)
    expect(isCitationWithin('10 CCR § 2695.7(b)', '10 CCR § 2695.5(e)')).toBe(
      false,
    )
  })
})

describe('scoreCitationSpan', () => {
  const corpusText = new Map([
    [
      '10 CCR § 2695.5(e)(1)',
      'the insurer shall acknowledge receipt of such notice within fifteen (15) calendar days',
    ],
  ])

  it('passes when every claim quote is present in its cited enacted text', () => {
    const claims = [
      {
        text: 'Acknowledge within 15 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote:
          'acknowledge receipt of such notice within fifteen (15) calendar days',
        chunkId: 'c1',
      },
    ]
    const r = scoreCitationSpan(claims, corpusText)
    expect(r.pass).toBe(true)
    expect(r.score).toBe(1)
  })

  it('fails when a quote is not in the cited section text', () => {
    const claims = [
      {
        text: 'Acknowledge within 40 days.',
        citation: '10 CCR § 2695.5(e)(1)',
        quote: 'within forty (40) calendar days',
        chunkId: 'c1',
      },
    ]
    const r = scoreCitationSpan(claims, corpusText)
    expect(r.pass).toBe(false)
    expect(r.score).toBe(0)
  })
})

describe('scoreFactFaithfulness', () => {
  const ack = {
    key: 'acknowledgement_days',
    value: 15,
    unit: 'calendar days',
    citation: '10 CCR § 2695.5(e)(1)',
  }

  it('all facts present → score 1', () => {
    const r = scoreFactFaithfulness(
      'The insurer must acknowledge within 15 calendar days.',
      [ack],
    )
    expect(r.pass).toBe(true)
    expect(r.score).toBe(1)
  })

  it('single-fact contradiction (15 expected, answer says 40) → score 0', () => {
    const r = scoreFactFaithfulness(
      'The insurer must acknowledge within 40 calendar days.',
      [ack],
    )
    expect(r.score).toBe(0)
    expect(r.detail.contradicted).toContain('acknowledgement_days')
  })

  it('multi-fact: an omitted fact is MISSING, not a false contradiction', () => {
    // Real g-full-timeline-overview facts (all "calendar days"). The answer
    // states acknowledgement (15), begin-investigation (15) and accept/deny (40)
    // and OMITS payment (30). 30 is absent, and every stated value (15, 40)
    // belongs to ANOTHER fact — so payment is missing, NOT a false contradiction.
    const facts = [
      ack,
      {
        key: 'begin_investigation_days',
        value: 15,
        unit: 'calendar days',
        citation: '10 CCR § 2695.5(e)(3)',
      },
      {
        key: 'accept_deny_days',
        value: 40,
        unit: 'calendar days',
        citation: '10 CCR § 2695.7(b)',
      },
      {
        key: 'payment_days',
        value: 30,
        unit: 'calendar days',
        citation: '10 CCR § 2695.7(h)',
      },
    ]
    const r = scoreFactFaithfulness(
      'The insurer must acknowledge within 15 calendar days, begin investigation within 15 calendar days, and accept or deny within 40 calendar days.',
      facts,
    )
    expect(r.detail.contradicted).toHaveLength(0)
    expect(r.detail.missing).toContain('payment_days')
    expect(r.score).toBeCloseTo(3 / 4, 5)
  })

  it('reads the statute parenthetical form "fifteen (15) calendar days"', () => {
    const r = scoreFactFaithfulness(
      'The insurer must acknowledge receipt within fifteen (15) calendar days.',
      [ack],
    )
    expect(r.score).toBe(1)
    expect(r.detail.present).toContain('acknowledgement_days')
  })
})

describe('scoreCitationAccuracy', () => {
  const required = ['10 CCR § 2695.5(e)', '10 CCR § 2695.7(b)(1)']
  const claim = (citation: string): EvalClaim => ({
    text: 't',
    citation,
    quote: 'q',
    chunkId: 'c',
  })

  it('recall 1, precision <1 when over-citing (descendant covers required)', () => {
    const r = scoreCitationAccuracy(
      [
        claim('10 CCR § 2695.5(e)(1)'), // descendant of required (e) -> covers
        claim('10 CCR § 2695.7(b)(1)'),
        claim('10 CCR § 2695.10(a)'), // irrelevant -> hurts precision
      ],
      required,
    )
    expect(r.detail.recall).toBe(1)
    expect(r.detail.precision).toBeCloseTo(2 / 3, 5)
  })

  it('recall <1 when a required controlling section is missing', () => {
    const r = scoreCitationAccuracy([claim('10 CCR § 2695.5(e)')], required)
    expect(r.detail.recall).toBe(0.5)
  })

  it('a broader/parent citation does NOT cover a specific required subsection', () => {
    const r = scoreCitationAccuracy(
      [claim('10 CCR § 2695.5(e)'), claim('10 CCR § 2695.7')],
      required,
    )
    // 2695.7 is an ANCESTOR of required 2695.7(b)(1) -> not covered.
    expect(r.detail.recall).toBe(0.5)
  })

  it('empty answer set (cites nothing) → precision 0, score 0, pass false', () => {
    const r = scoreCitationAccuracy([], required)
    expect(r.detail.precision).toBe(0)
    expect(r.detail.recall).toBe(0)
    expect(r.score).toBe(0)
    expect(r.pass).toBe(false)
  })
})

describe('scoreSemanticFaithfulness', () => {
  const claims: EvalClaim[] = [
    {
      text: 'The insurer must acknowledge a claim within fifteen calendar days.',
      citation: '10 CCR § 2695.5(e)(1)',
      quote: 'acknowledge receipt of notice within fifteen calendar days',
      chunkId: 'c1',
    },
  ]

  it('passes when the judge entails every claim from its quote', async () => {
    const r = await scoreSemanticFaithfulness(claims, new FakeJudge())
    expect(r.pass).toBe(true)
    expect(r.score).toBe(1)
  })

  it('fails when the judge rejects a claim', async () => {
    const key = `${claims[0].text} ${claims[0].quote}`
    const r = await scoreSemanticFaithfulness(
      claims,
      new FakeJudge(new Map([[key, false]])),
    )
    expect(r.pass).toBe(false)
    expect(r.score).toBe(0)
  })
})

const answered: GoldenOutput['answer'] = {
  kind: 'answered',
  text: 'a',
  claims: [
    { text: 'a', citation: '10 CCR § 2695.5(e)(1)', quote: 'q', chunkId: 'c' },
  ],
}
const refused: GoldenOutput['answer'] = {
  kind: 'refused',
  reason: 'no_verified_claims',
}

describe('classifyRefusal', () => {
  it('labels the four cells', () => {
    expect(classifyRefusal('answer', answered)).toBe('true-answer')
    expect(classifyRefusal('answer', refused)).toBe('over-refused')
    expect(classifyRefusal('refuse', refused)).toBe('true-refusal')
    expect(classifyRefusal('refuse', answered)).toBe('should-have-refused')
  })
})

describe('scoreRetrieval', () => {
  const passage = (citation: string) => ({
    chunkId: 'c',
    citation,
    heading: null,
    text: 't',
    rerankScore: 0,
    sourceUrl: 'https://example.test',
  })

  it('citationRecall + MRR over required citations (rank-1 hit)', () => {
    const r = scoreRetrieval(
      [passage('10 CCR § 2695.5(e)(1)'), passage('10 CCR § 2695.10(a)')],
      ['10 CCR § 2695.5(e)'], // covered by the descendant at rank 1
    )
    expect(r.citationRecall).toBe(1)
    expect(r.citationMrr).toBe(1)
  })

  it('records a miss as recall 0 / MRR 0', () => {
    const r = scoreRetrieval(
      [passage('10 CCR § 2695.10(a)')],
      ['10 CCR § 2695.7(b)'],
    )
    expect(r.citationRecall).toBe(0)
    expect(r.citationMrr).toBe(0)
  })
})

describe('scoreGoldenSet', () => {
  const goldenItem: GoldenItem = {
    id: 'g-ack',
    question: 'ack?',
    expectedBehavior: 'answer',
    referenceAnswer: 'within 15 calendar days',
    requiredCitations: ['10 CCR § 2695.5(e)(1)'],
    expectedFacts: [
      {
        key: 'acknowledgement_days',
        value: 15,
        unit: 'calendar days',
        citation: '10 CCR § 2695.5(e)(1)',
      },
    ],
    category: 'single-section',
    provenance: {
      report: 'enacted-text',
      enactedText: ['10 CCR § 2695.5(e)(1)'],
    },
  }
  const noAnswerItem: NoAnswerItem = {
    id: 'na-ny',
    question: 'NY reg?',
    expectedBehavior: 'refuse',
    refusalRationale: 'out of corpus',
    outOfScopeKind: 'other-state',
  }
  const corpusText = new Map([
    [
      '10 CCR § 2695.5(e)(1)',
      'acknowledge receipt of notice within fifteen (15) calendar days',
    ],
  ])

  it('aggregates into retrieval/generation/refusal groups', async () => {
    const outputs = [
      {
        id: 'g-ack',
        question: 'ack?',
        answer: {
          kind: 'answered' as const,
          text: 'The insurer must acknowledge within 15 calendar days.',
          claims: [
            {
              text: 'The insurer must acknowledge within 15 calendar days.',
              citation: '10 CCR § 2695.5(e)(1)',
              quote:
                'acknowledge receipt of notice within fifteen (15) calendar days',
              chunkId: 'c1',
            },
          ],
        },
        passages: [
          {
            chunkId: 'c1',
            citation: '10 CCR § 2695.5(e)(1)',
            heading: null,
            text: 't',
            rerankScore: 1,
            sourceUrl: 'https://x.test',
          },
        ],
      },
      {
        id: 'na-ny',
        question: 'NY reg?',
        answer: { kind: 'refused' as const, reason: 'no_retrieval' as const },
        passages: [],
      },
    ]
    const card = await scoreGoldenSet(outputs, [goldenItem], [noAnswerItem], {
      corpusText,
      judge: new FakeJudge(),
    })
    expect(card.refusal.precision).toBe(1) // no over-refusals, the na item refused
    expect(card.refusal.recall).toBe(1)
    expect(card.generation.factFaithfulness).toBe(1)
    expect(card.generation.citationValidity).toBe(1)
    expect(card.retrieval.citationRecall).toBe(1)
    expect(card.counts).toMatchObject({
      answerable: 1,
      noAnswer: 1,
      answered: 1,
      refused: 1,
    })
    expect(card.items).toHaveLength(2)
  })

  it('an over-refused answerable item is an E failure, not an A-D zero', async () => {
    // The dominant D5 cluster: an answerable item the pipeline refuses. It must
    // drop refusal precision and count as overRefused, while NOT contaminating
    // the generation averages (no answered item → vacuous 1, not 0) and STILL
    // contributing its retrieval signal (retrieval ran before the refusal).
    const outputs = [
      {
        id: 'g-ack',
        question: 'ack?',
        answer: {
          kind: 'refused' as const,
          reason: 'no_verified_claims' as const,
        },
        passages: [
          {
            chunkId: 'c1',
            citation: '10 CCR § 2695.5(e)(1)',
            heading: null,
            text: 't',
            rerankScore: 1,
            sourceUrl: 'https://x.test',
          },
        ],
      },
    ]
    const card = await scoreGoldenSet(outputs, [goldenItem], [], {
      corpusText,
      judge: new FakeJudge(),
    })
    expect(card.refusal.precision).toBe(0) // tp 0, fp 1 → 0/(0+1)
    expect(card.counts.overRefused).toBe(1)
    // generation NOT contaminated by the refusal — vacuous 1, not 0:
    expect(card.generation.citationValidity).toBe(1)
    expect(card.generation.factFaithfulness).toBe(1)
    // retrieval STILL ran (required citation present at rank 1):
    expect(card.retrieval.citationRecall).toBe(1)
    expect(card.counts).toMatchObject({
      answerable: 1,
      noAnswer: 0,
      answered: 0,
      refused: 1,
    })
  })
})

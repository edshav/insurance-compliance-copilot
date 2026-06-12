import { describe, expect, it } from 'vitest'
import {
  assembleDiffPayload,
  buildProposalResult,
  toDiffCard,
} from './assemble-diff'
import type { CardPassage } from './types'
import type { RegisterRow } from '#/artifact'

const row: RegisterRow = {
  id: 'ack-timeline',
  clauseRef: '§1.2 Claim acknowledgement',
  clauseText:
    'We acknowledge receipt of a claim within 20 calendar days of notice.',
  controllingCitations: [
    {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.5',
      subsectionPath: ['e', '1'],
    },
  ],
  status: 'conflict',
}

const lawPassages: CardPassage[] = [
  {
    chunkId: 'c1',
    citation: '10 CCR § 2695.5(e)(1)',
    heading: 'Duties Upon Receipt of Communications',
    text: 'no event more than fifteen (15) calendar days later',
    sourceUrl: 'https://law.test/2695.5',
  },
  {
    chunkId: 'c2',
    citation: '10 CCR § 2695.5(e)(1)',
    heading: null,
    text: 'a second chunk under the same citation',
    sourceUrl: 'https://law.test/2695.5',
  },
]

const raw = {
  revisedClauseText:
    'We acknowledge receipt of a claim within 15 calendar days of notice.',
  rationale: '10 CCR § 2695.5(e)(1) allows at most 15 calendar days.',
}

describe('assembleDiffPayload', () => {
  it('assembles a proposed diff card from a usable raw proposal', () => {
    const out = assembleDiffPayload('acme-sop', row, raw, lawPassages)
    if (out.kind !== 'proposed') throw new Error('expected a proposal')
    expect(out.clauseRef).toBe(row.clauseRef)
    expect(out.diff).toEqual({
      artifactId: 'acme-sop',
      rowId: 'ack-timeline',
      before: { clauseText: row.clauseText, status: 'conflict' },
      after: { clauseText: raw.revisedClauseText, status: 'conforms' },
      citations: row.controllingCitations,
      rationale: raw.rationale,
    })
    expect(out.textDiff).toContainEqual({ type: 'del', text: '20' })
    expect(out.textDiff).toContainEqual({ type: 'ins', text: '15' })
    expect(out.lawPassages).toEqual(lawPassages)
  })

  it('dedupes the display citations by citation string', () => {
    const out = assembleDiffPayload('acme-sop', row, raw, lawPassages)
    if (out.kind !== 'proposed') throw new Error('expected a proposal')
    expect(out.citations).toEqual([
      {
        citation: '10 CCR § 2695.5(e)(1)',
        sourceUrl: 'https://law.test/2695.5',
      },
    ])
  })

  it('trims the revised clause text and rationale', () => {
    const out = assembleDiffPayload(
      'acme-sop',
      row,
      {
        revisedClauseText: `  ${raw.revisedClauseText}  `,
        rationale: `  ${raw.rationale} `,
      },
      lawPassages,
    )
    if (out.kind !== 'proposed') throw new Error('expected a proposal')
    expect(out.diff.after.clauseText).toBe(raw.revisedClauseText)
    expect(out.diff.rationale).toBe(raw.rationale)
  })

  it('returns no_proposal/unchanged when the revision echoes the clause', () => {
    const out = assembleDiffPayload(
      'acme-sop',
      row,
      { revisedClauseText: row.clauseText, rationale: 'no change' },
      lawPassages,
    )
    expect(out).toEqual({ kind: 'no_proposal', reason: 'unchanged' })
  })

  it('treats a whitespace-only difference as unchanged', () => {
    const out = assembleDiffPayload(
      'acme-sop',
      row,
      {
        revisedClauseText: `  ${row.clauseText.replace(/ /g, '  ')}`,
        rationale: 'cosmetic',
      },
      lawPassages,
    )
    expect(out).toEqual({ kind: 'no_proposal', reason: 'unchanged' })
  })

  it('returns no_proposal/invalid for an empty revision', () => {
    const out = assembleDiffPayload(
      'acme-sop',
      row,
      { revisedClauseText: '   ', rationale: 'r' },
      lawPassages,
    )
    expect(out).toEqual({ kind: 'no_proposal', reason: 'invalid' })
  })

  it('returns no_proposal/invalid for an overlong revision', () => {
    const out = assembleDiffPayload(
      'acme-sop',
      row,
      { revisedClauseText: 'x'.repeat(801), rationale: 'r' },
      lawPassages,
    )
    expect(out).toEqual({ kind: 'no_proposal', reason: 'invalid' })
  })

  it('returns no_proposal/invalid for an empty rationale', () => {
    const out = assembleDiffPayload(
      'acme-sop',
      row,
      { revisedClauseText: raw.revisedClauseText, rationale: '  ' },
      lawPassages,
    )
    expect(out).toEqual({ kind: 'no_proposal', reason: 'invalid' })
  })
})

describe('buildProposalResult / toDiffCard (domain split)', () => {
  it('buildProposalResult returns a proposed ProposalResult WITHOUT textDiff', () => {
    const out = buildProposalResult('acme-sop', row, raw, lawPassages)
    if (out.kind !== 'proposed') throw new Error('expected a proposal')
    expect('textDiff' in out).toBe(false)
    expect(out.diff.after.clauseText).toBe(raw.revisedClauseText)
    expect(out.citations).toEqual([
      {
        citation: '10 CCR § 2695.5(e)(1)',
        sourceUrl: 'https://law.test/2695.5',
      },
    ])
  })

  it('buildProposalResult returns no_proposal on an unchanged revision', () => {
    const out = buildProposalResult(
      'acme-sop',
      row,
      { revisedClauseText: row.clauseText, rationale: 'no change' },
      lawPassages,
    )
    expect(out).toEqual({ kind: 'no_proposal', reason: 'unchanged' })
  })

  it('toDiffCard adds the word diff to a proposed result', () => {
    const card = toDiffCard(
      buildProposalResult('acme-sop', row, raw, lawPassages),
    )
    if (card.kind !== 'proposed') throw new Error('expected a proposal')
    expect(card.textDiff).toContainEqual({ type: 'del', text: '20' })
    expect(card.textDiff).toContainEqual({ type: 'ins', text: '15' })
  })

  it('toDiffCard passes no_proposal through unchanged', () => {
    expect(toDiffCard({ kind: 'no_proposal', reason: 'invalid' })).toEqual({
      kind: 'no_proposal',
      reason: 'invalid',
    })
  })
})

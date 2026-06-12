import { describe, expect, it } from 'vitest'
import { matchImpact } from './impact'
import type { CitationPath } from '#/shared'
import type {
  ComplianceRegister,
  ConformanceStatus,
  RegisterRow,
} from '#/artifact'

const cite = (
  section: string,
  subs: string[] = [],
  instrument: CitationPath['instrument'] = '10 CCR',
): CitationPath => ({
  jurisdiction: 'CA',
  instrument,
  section,
  subsectionPath: subs,
})

const row = (
  id: string,
  status: ConformanceStatus,
  cites: CitationPath[],
): RegisterRow => ({
  id,
  clauseRef: `§${id}`,
  clauseText: `clause ${id}`,
  controllingCitations: cites,
  status,
})

const reg = (rows: RegisterRow[]): ComplianceRegister => ({
  artifactId: 'r',
  title: 't',
  jurisdiction: 'CA',
  version: '1',
  synthetic: true,
  provenanceNote: 'test register',
  rows,
})

describe('matchImpact', () => {
  it('matches identical paths as exact, with formatted citations', () => {
    const out = matchImpact(
      [cite('2695.5', ['e', '1'])],
      reg([row('ack', 'conflict', [cite('2695.5', ['e', '1'])])]),
    )
    expect(out).toHaveLength(1)
    expect(out[0].rowId).toBe('ack')
    expect(out[0].matches).toEqual([
      {
        claimCitation: '10 CCR § 2695.5(e)(1)',
        controllingCitation: '10 CCR § 2695.5(e)(1)',
        precision: 'exact',
      },
    ])
  })

  it('matches a deeper claim as claim-narrower', () => {
    const out = matchImpact(
      [cite('2695.5', ['e', '1'])],
      reg([row('a', 'conforms', [cite('2695.5', ['e'])])]),
    )
    expect(out[0].matches[0].precision).toBe('claim-narrower')
  })

  it('matches a shallower claim as claim-broader', () => {
    const out = matchImpact(
      [cite('2695.5')],
      reg([row('a', 'conforms', [cite('2695.5', ['e', '2'])])]),
    )
    expect(out[0].matches[0].precision).toBe('claim-broader')
  })

  it('does not match different sections, instruments, or diverging subsections', () => {
    const register = reg([
      row('other-section', 'conflict', [cite('2695.7', ['b'])]),
      row('other-instrument', 'conflict', [cite('2695.5', ['e'], 'Ins. Code')]),
      row('diverging', 'conflict', [cite('2695.5', ['b'])]),
    ])
    expect(matchImpact([cite('2695.5', ['e'])], register)).toEqual([])
  })

  it('sorts conflict first, then not_assessed, then conforms; ties by clauseRef', () => {
    const c = [cite('2695.5', ['e'])]
    const out = matchImpact(
      c,
      reg([
        row('z-conforms', 'conforms', c),
        row('b-conflict', 'conflict', c),
        row('m-unassessed', 'not_assessed', c),
        row('a-conflict', 'conflict', c),
      ]),
    )
    expect(out.map((r) => r.rowId)).toEqual([
      'a-conflict',
      'b-conflict',
      'm-unassessed',
      'z-conforms',
    ])
  })

  it('excludes a not_assessed row with no controlling citations', () => {
    const out = matchImpact(
      [cite('2695.5', ['e'])],
      reg([row('unmapped', 'not_assessed', [])]),
    )
    expect(out).toEqual([])
  })

  it('returns one match per claim-citation/controlling-citation pair', () => {
    const out = matchImpact(
      [cite('2695.5', ['e']), cite('2695.5', ['e', '1'])],
      reg([row('a', 'conflict', [cite('2695.5', ['e'])])]),
    )
    expect(out[0].matches).toHaveLength(2)
  })
})

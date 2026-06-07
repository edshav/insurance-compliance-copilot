import { describe, expect, it } from 'vitest'
import { formatCitation, parseCitation } from './citation'
import type { CitationPath } from './corpus-schema'

const cases: Array<[CitationPath, string]> = [
  [
    {
      jurisdiction: 'CA',
      instrument: 'Ins. Code',
      section: '790.03',
      subsectionPath: ['h', '1'],
    },
    'Cal. Ins. Code § 790.03(h)(1)',
  ],
  [
    {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.7',
      subsectionPath: ['b', '1'],
    },
    '10 CCR § 2695.7(b)(1)',
  ],
  [
    {
      jurisdiction: 'CA',
      instrument: '10 CCR',
      section: '2695.7',
      subsectionPath: [],
    },
    '10 CCR § 2695.7',
  ],
]

describe('formatCitation', () => {
  it.each(cases)('renders %j as %s', (path, expected) => {
    expect(formatCitation(path)).toBe(expected)
  })
})

describe('parseCitation', () => {
  it.each(cases)('round-trips %s', (path, str) => {
    expect(parseCitation(str)).toEqual(path)
  })

  it('throws on an unparseable citation', () => {
    expect(() => parseCitation('not a citation')).toThrow()
  })
})

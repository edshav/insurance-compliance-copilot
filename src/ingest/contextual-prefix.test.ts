import { describe, expect, it } from 'vitest'
import { renderContextPrefix } from './contextual-prefix'
import type { CitationPath } from '#/shared'

function path(
  instrument: '10 CCR' | 'Ins. Code',
  section: string,
  subsectionPath: Array<string>,
): CitationPath {
  return { jurisdiction: 'CA', instrument, section, subsectionPath }
}

describe('renderContextPrefix', () => {
  it('renders section citation + heading + subsection', () => {
    expect(
      renderContextPrefix(
        path('10 CCR', '2695.5', ['e', '2']),
        'Duties Upon Receipt of Communications',
      ),
    ).toBe(
      '10 CCR § 2695.5 — Duties Upon Receipt of Communications; subsection (e)(2):',
    )
  })

  it('drops the heading clause when there is no heading', () => {
    expect(
      renderContextPrefix(path('Ins. Code', '790.03', ['h', '1']), undefined),
    ).toBe('Cal. Ins. Code § 790.03; subsection (h)(1):')
  })

  it('drops the subsection clause for a section-root leaf', () => {
    expect(renderContextPrefix(path('10 CCR', '2695.1', []), 'Scope')).toBe(
      '10 CCR § 2695.1 — Scope:',
    )
  })
})

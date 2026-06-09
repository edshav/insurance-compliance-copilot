import { describe, expect, it } from 'vitest'
import { formatHit } from './retrieve-query'
import type { FusedHit } from './retrieve/rrf'

describe('formatHit', () => {
  it('renders rank, citation, arms, both scores, and a snippet', () => {
    const hit: FusedHit = {
      chunk: {
        chunkId: 'inscode-790.03-c',
        corpus: 'ca',
        instrument: 'Ins. Code',
        section: '790.03',
        subsectionPath: ['c'],
        citation: 'Cal. Ins. Code § 790.03(c)',
        heading: null,
        contextPrefix: '',
        body: 'The insurer shall effectuate prompt fair and equitable settlement.',
        charCount: 65,
        source: {
          url: 'https://x.test',
          retrievedDate: '2026-06-06',
          instrument: 'Ins. Code',
          sectionLabel: '§ 790.03',
          sourceDocVersion: '1',
        },
      },
      rank: 1,
      rerankScore: 0.93,
      rrfScore: 0.0325,
      arms: ['dense', 'sparse'],
    }
    const out = formatHit(hit)
    expect(out).toContain('1. Cal. Ins. Code § 790.03(c)')
    expect(out).toContain('[dense+sparse]')
    expect(out).toContain('rrf=0.0325')
    expect(out).toContain('rerank=0.9300')
    expect(out).toContain('The insurer shall effectuate prompt fair')
    expect(out.endsWith('…')).toBe(false) // short body: no truncation marker
  })

  it('appends an ellipsis when the body is truncated past 100 chars', () => {
    const longBody =
      'The insurer shall, upon receiving proof of claim, immediately, but in no event more than forty calendar days later, accept or deny the claim in writing and state all bases for any denial.'
    const hit: FusedHit = {
      chunk: {
        chunkId: 'ccr-2695.7-b',
        corpus: 'ca',
        instrument: '10 CCR',
        section: '2695.7',
        subsectionPath: ['b'],
        citation: '10 CCR § 2695.7(b)',
        heading: null,
        contextPrefix: '',
        body: longBody,
        charCount: longBody.length,
        source: {
          url: 'https://x.test',
          retrievedDate: '2026-06-06',
          instrument: '10 CCR',
          sectionLabel: '§ 2695.7',
          sourceDocVersion: '1',
        },
      },
      rank: 2,
      rerankScore: 0.5,
      rrfScore: 0.01,
      arms: ['sparse'],
    }
    const out = formatHit(hit)
    expect(out.endsWith('…')).toBe(true)
    expect(out).toContain('[sparse]')
  })
})

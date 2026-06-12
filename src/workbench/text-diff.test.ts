import { describe, expect, it } from 'vitest'
import { wordDiff } from './text-diff'

describe('wordDiff', () => {
  it('returns one same-segment for identical texts', () => {
    expect(wordDiff('a b c', 'a b c')).toEqual([
      { type: 'same', text: 'a b c' },
    ])
  })

  it('marks a single-word replacement as del + ins', () => {
    expect(
      wordDiff('within 20 calendar days', 'within 15 calendar days'),
    ).toEqual([
      { type: 'same', text: 'within' },
      { type: 'del', text: '20' },
      { type: 'ins', text: '15' },
      { type: 'same', text: 'calendar days' },
    ])
  })

  it('marks a pure insertion', () => {
    expect(
      wordDiff('acknowledge receipt', 'acknowledge written receipt'),
    ).toEqual([
      { type: 'same', text: 'acknowledge' },
      { type: 'ins', text: 'written' },
      { type: 'same', text: 'receipt' },
    ])
  })

  it('marks a pure deletion', () => {
    expect(
      wordDiff('acknowledge written receipt', 'acknowledge receipt'),
    ).toEqual([
      { type: 'same', text: 'acknowledge' },
      { type: 'del', text: 'written' },
      { type: 'same', text: 'receipt' },
    ])
  })

  it('merges consecutive changed words into one segment per type', () => {
    expect(
      wordDiff('we deny claims fast', 'we approve all claims fast'),
    ).toEqual([
      { type: 'same', text: 'we' },
      { type: 'del', text: 'deny' },
      { type: 'ins', text: 'approve all' },
      { type: 'same', text: 'claims fast' },
    ])
  })

  it('treats an empty before as one insertion', () => {
    expect(wordDiff('', 'new text')).toEqual([
      { type: 'ins', text: 'new text' },
    ])
  })

  it('treats an empty after as one deletion', () => {
    expect(wordDiff('old text', '')).toEqual([
      { type: 'del', text: 'old text' },
    ])
  })

  it('normalizes whitespace runs to single spaces', () => {
    expect(wordDiff('a  b', 'a \n b')).toEqual([{ type: 'same', text: 'a b' }])
  })
})

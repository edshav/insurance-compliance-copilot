// src/workbench/text-diff.ts

/** One run of the word-level diff the card renders; `text` is words rejoined
 *  with single spaces (display form — not a byte-faithful reconstruction). */
export type DiffSegment = { type: 'same' | 'del' | 'ins'; text: string }

const tokenize = (s: string): string[] =>
  s.split(/\s+/).filter((w) => w.length > 0)

/**
 * Word-level LCS diff of two clause texts — small inputs (SOP clauses), so the
 * O(n·m) table is fine. At a replacement point deletions are emitted before
 * insertions; consecutive words of one type merge into a single segment.
 */
export function wordDiff(before: string, after: string): DiffSegment[] {
  const a = tokenize(before)
  const b = tokenize(after)

  // lcs[i][j] = LCS length of a[i..] vs b[j..]
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () =>
    Array.from({ length: b.length + 1 }, () => 0),
  )
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] =
        a[i] === b[j]
          ? lcs[i + 1][j + 1] + 1
          : Math.max(lcs[i + 1][j], lcs[i][j + 1])
    }
  }

  const segments: DiffSegment[] = []
  const push = (type: DiffSegment['type'], word: string) => {
    const last = segments[segments.length - 1]
    if (last && last.type === type) last.text += ` ${word}`
    else segments.push({ type, text: word })
  }

  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      push('same', a[i])
      i++
      j++
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      push('del', a[i])
      i++
    } else {
      push('ins', b[j])
      j++
    }
  }
  while (i < a.length) push('del', a[i++])
  while (j < b.length) push('ins', b[j++])
  return segments
}

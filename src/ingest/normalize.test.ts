import { describe, expect, it } from 'vitest'
import { normalizeForCompare } from './normalize'

describe('normalizeForCompare', () => {
  it('converts CRLF to LF', () => {
    expect(normalizeForCompare('a\r\nb')).toBe('a\nb')
  })
  it('strips trailing whitespace per line', () => {
    expect(normalizeForCompare('a   \nb\t')).toBe('a\nb')
  })
  it('strips trailing blank lines', () => {
    expect(normalizeForCompare('a\nb\n\n\n')).toBe('a\nb')
  })
})

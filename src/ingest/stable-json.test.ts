import { describe, expect, it } from 'vitest'
import { stableStringify } from './stable-json'

describe('stableStringify', () => {
  it('is insensitive to object key order', () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(
      stableStringify({ b: 2, a: 1 }),
    )
  })

  it('recurses into nested objects and arrays', () => {
    expect(stableStringify({ x: [{ b: 1, a: 2 }] })).toBe(
      stableStringify({ x: [{ a: 2, b: 1 }] }),
    )
  })

  it('distinguishes different values', () => {
    expect(stableStringify({ a: 1 })).not.toBe(stableStringify({ a: 2 }))
  })
})

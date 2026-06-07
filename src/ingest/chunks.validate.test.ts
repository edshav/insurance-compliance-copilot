import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateChunks } from './validate-chunks'

describe('CA corpus chunks', () => {
  it('are faithful, schema-valid, and cover every leaf', () => {
    const result = validateChunks(join(process.cwd(), 'corpus', 'ca'))
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })
})

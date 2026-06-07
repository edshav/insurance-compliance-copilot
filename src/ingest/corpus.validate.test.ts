import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { validateCorpus } from './validate-corpus'

describe('CA corpus', () => {
  it('is faithful, schema-valid, and fully covered', () => {
    const result = validateCorpus(join(process.cwd(), 'corpus', 'ca'))
    expect(result.errors).toEqual([])
    expect(result.ok).toBe(true)
  })
})

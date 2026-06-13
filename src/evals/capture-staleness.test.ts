import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  captureMetaPath,
  goldenHash,
  pipelineHash,
  readCaptureMeta,
} from './capture-meta'

describe('capture-meta hashers', () => {
  it('produce stable 64-char hex digests', () => {
    expect(goldenHash()).toMatch(/^[0-9a-f]{64}$/)
    expect(pipelineHash()).toMatch(/^[0-9a-f]{64}$/)
  })
})

// The staleness GATE: the committed capture's recorded hashes must match the
// working tree. A pipeline-source or golden-data edit without a refresh fails
// here, in `pnpm check`, with a pointer to the refresh workflow.
describe('frozen capture is not stale', () => {
  it('committed capture-meta.json matches the current golden + pipeline hashes', () => {
    if (!existsSync(captureMetaPath())) {
      // Before the first real capture there is no meta to check.
      return
    }
    const meta = readCaptureMeta()
    expect(
      meta.goldenHash,
      'golden data changed — run eval-refresh and recommit the capture',
    ).toBe(goldenHash())
    expect(
      meta.pipelineHash,
      'pipeline code changed — run eval-refresh and recommit the capture',
    ).toBe(pipelineHash())
  })
})

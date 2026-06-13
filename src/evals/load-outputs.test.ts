import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadGoldenOutputs } from './load'

describe('loadGoldenOutputs', () => {
  it('parses an ndjson file, skipping blank lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'icc-outputs-'))
    const path = join(dir, 'outputs.ndjson')
    const lines = [
      JSON.stringify({
        id: 'g-ack',
        question: 'ack?',
        answer: {
          kind: 'answered',
          text: 'within 15 days',
          claims: [
            {
              text: 'within 15 days',
              citation: '10 CCR § 2695.5(e)(1)',
              quote: 'q',
              chunkId: 'c',
            },
          ],
        },
        passages: [],
      }),
      '',
      JSON.stringify({
        id: 'na-ny',
        question: 'NY?',
        answer: { kind: 'refused', reason: 'no_retrieval' },
        passages: [],
      }),
    ]
    writeFileSync(path, lines.join('\n') + '\n')
    const out = loadGoldenOutputs(path)
    expect(out.map((o) => o.id)).toEqual(['g-ack', 'na-ny'])
  })
})

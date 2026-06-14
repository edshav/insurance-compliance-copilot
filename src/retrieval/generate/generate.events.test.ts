// src/retrieval/generate/generate.events.test.ts
import { describe, expect, it } from 'vitest'
import type { RetrievedChunk } from '../store/types'
import type { FusedHit } from '../retrieve/rrf'
import type { Generator, RawGeneration } from './types'
import type { PipelineStep } from '../events'
import { generateAnswer } from './generate'

function hit(chunkId: string, body: string): FusedHit {
  const chunk: RetrievedChunk = {
    chunkId,
    corpus: 'ca',
    instrument: '10 CCR',
    section: '2695.5',
    subsectionPath: [],
    citation: `10 CCR § ${chunkId}`,
    heading: null,
    contextPrefix: '',
    body,
    charCount: body.length,
    source: {
      url: 'https://example.test',
      retrievedDate: '2026-06-09',
      instrument: '10 CCR',
      sectionLabel: '§ 2695.5',
      sourceDocVersion: '1',
    },
  }
  return { chunk, rank: 1, rerankScore: 0.9, rrfScore: 0.5, arms: ['dense'] }
}

const genWith = (raw: RawGeneration): Generator => ({
  id: 'fake',
  async generate() {
    return raw
  },
})

const PASSAGE_BODY =
  'An insurer must acknowledge notice of a claim within 15 calendar days.'

describe('generateAnswer onStep emission', () => {
  it('answered path: generate then verify with kept/dropped counts', async () => {
    const steps: PipelineStep[] = []
    const raw: RawGeneration = {
      refused: false,
      claims: [
        {
          text: 'Acknowledge within 15 days.',
          citation: '10 CCR § a',
          quote: 'acknowledge notice of a claim within 15 calendar days',
        },
        {
          text: 'Unsupported sentence.',
          citation: '10 CCR § a',
          quote: 'this phrase is absent from the passage entirely',
        },
      ],
    }
    await generateAnswer(
      'deadline?',
      [hit('a', PASSAGE_BODY)],
      { generator: genWith(raw) },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([
      { type: 'generate' },
      { type: 'verify', kept: 1, dropped: 1 },
    ])
  })

  it('model-instructed refusal: generate, NO verify', async () => {
    const steps: PipelineStep[] = []
    await generateAnswer(
      'deadline?',
      [hit('a', PASSAGE_BODY)],
      { generator: genWith({ refused: true, reason: 'cannot answer' }) },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([{ type: 'generate' }])
  })

  it('pre-gate refusal (no retrieval): NO generate, NO verify', async () => {
    const steps: PipelineStep[] = []
    await generateAnswer(
      'deadline?',
      [],
      { generator: genWith({ refused: true, reason: 'x' }) },
      undefined,
      (s) => steps.push(s),
    )
    expect(steps).toEqual([])
  })
})

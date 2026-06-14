// src/server/stream.test.ts
import { describe, expect, it } from 'vitest'
import type { StreamEvent } from '#/workbench'
import { sseResponse } from './stream'

async function bodyText(res: Response): Promise<string> {
  return await res.text()
}

describe('sseResponse', () => {
  it('streams emitted frames then a terminal done, with the SSE content type', async () => {
    const res = sseResponse(
      async (emit: (e: StreamEvent) => void) => {
        emit({ type: 'route', complexity: 'cheap', signals: [] })
        emit({
          type: 'card',
          result: {
            kind: 'refused',
            question: 'q',
            reason: 'no_retrieval',
            route: { complexity: 'cheap', signals: [], iterations: 1 },
          },
        })
      },
      { route: '/api/answer/stream', failureMessage: 'Answering failed.' },
    )
    expect(res.headers.get('content-type')).toBe('text/event-stream')
    const text = await bodyText(res)
    expect(text).toContain('event: route')
    expect(text).toContain('event: card')
    expect(text.trimEnd().endsWith('event: done\ndata: {"type":"done"}')).toBe(
      true,
    )
    expect(text).not.toContain('event: error')
    // done is always after card (load-bearing terminal-contract invariant)
    expect(text.indexOf('event: card')).toBeLessThan(
      text.indexOf('event: done'),
    )
  })

  it('emits an in-band error (not a throw) and no done when produce throws', async () => {
    const res = sseResponse(
      async () => {
        throw new Error('boom: secret internal detail')
      },
      { route: '/api/answer/stream', failureMessage: 'Answering failed.' },
    )
    const text = await bodyText(res)
    expect(text).toContain('event: error')
    expect(text).toContain('Answering failed.')
    expect(text).not.toContain('secret internal detail') // safe message only
    expect(text).not.toContain('event: done')
  })
})

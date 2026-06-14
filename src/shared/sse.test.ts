// src/shared/sse.test.ts
import { describe, expect, it } from 'vitest'
import { createSseDecoder, encodeSseFrame } from './sse'

describe('encodeSseFrame', () => {
  it('emits an event: line, a data: JSON line, and a blank-line terminator', () => {
    expect(
      encodeSseFrame('route', { type: 'route', complexity: 'cheap' }),
    ).toBe('event: route\ndata: {"type":"route","complexity":"cheap"}\n\n')
  })
})

describe('createSseDecoder', () => {
  it('round-trips a sequence of frames', () => {
    const decode = createSseDecoder()
    const wire =
      encodeSseFrame('route', { type: 'route' }) +
      encodeSseFrame('done', { type: 'done' })
    expect(decode(wire)).toEqual([
      { event: 'route', data: '{"type":"route"}' },
      { event: 'done', data: '{"type":"done"}' },
    ])
  })

  it('reassembles a frame split across two chunks', () => {
    const decode = createSseDecoder()
    const frame = encodeSseFrame('verify', {
      type: 'verify',
      kept: 4,
      dropped: 1,
    })
    const mid = Math.floor(frame.length / 2)
    expect(decode(frame.slice(0, mid))).toEqual([]) // incomplete — buffered
    expect(decode(frame.slice(mid))).toEqual([
      { event: 'verify', data: '{"type":"verify","kept":4,"dropped":1}' },
    ])
  })

  it('passes through a frame whose event name is unknown (forward compatibility)', () => {
    const decode = createSseDecoder()
    expect(
      decode(encodeSseFrame('rerank', { type: 'rerank', model: 'x' })),
    ).toEqual([{ event: 'rerank', data: '{"type":"rerank","model":"x"}' }])
  })
})

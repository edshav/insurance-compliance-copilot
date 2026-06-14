// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { encodeSseFrame } from '#/shared'
import type { AnswerResult, StreamEvent } from '#/workbench'
import { useAnswerStream } from './use-answer-stream'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const answered: AnswerResult = {
  kind: 'answered',
  question: 'q',
  answer: '15 days to acknowledge.',
  claims: [],
  passages: [],
  impact: [],
  artifactId: 'acme-first-party-claims-sop',
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

/** A Response whose body streams the given events as SSE frames. */
function sseResponseOf(events: StreamEvent[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder()
      for (const e of events)
        controller.enqueue(enc.encode(encodeSseFrame(e.type, e)))
      controller.close()
    },
  })
  return new Response(body, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  })
}

describe('useAnswerStream', () => {
  it('accumulates steps, then the card, then status done', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'route', complexity: 'cheap', signals: [] },
            { type: 'generate' },
            { type: 'verify', kept: 1, dropped: 0 },
            { type: 'card', result: answered },
            { type: 'done' },
          ]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(result.current.card).toEqual(answered)
    expect(result.current.steps.map((s) => s.type)).toEqual([
      'route',
      'generate',
      'verify',
    ])
  })

  it('sets an error from an in-band error event', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'generate' },
            { type: 'error', message: 'Answering failed.' },
          ]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toBe('Answering failed.')
  })

  it('treats EOF without done/error as a truncation error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([{ type: 'route', complexity: 'cheap', signals: [] }]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toMatch(/unexpectedly/i)
  })

  it('ignores an unknown event type and still renders the card', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'rerank', model: 'x' } as unknown as StreamEvent,
            { type: 'card', result: answered },
            { type: 'done' },
          ]),
        ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('done'))
    expect(result.current.card).toEqual(answered)
  })

  it('surfaces a non-OK pre-stream JSON error', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'Rate limit exceeded. Please retry shortly.',
          }),
          {
            status: 429,
            headers: { 'content-type': 'application/json' },
          },
        ),
      ),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toBe(
      'Rate limit exceeded. Please retry shortly.',
    )
  })

  it('surfaces a friendly message when the request rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    )
    const { result } = renderHook(() => useAnswerStream())
    act(() => result.current.ask('q'))
    await waitFor(() => expect(result.current.status).toBe('error'))
    expect(result.current.error).toMatch(/Could not reach the server/)
  })
})

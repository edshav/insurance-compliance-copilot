// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { encodeSseFrame } from '#/shared'
import type { AnswerResult, StreamEvent } from '#/workbench'
import { WorkbenchPage } from './workbench-page'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const answered: AnswerResult = {
  kind: 'answered',
  question: 'deadline?',
  answer: '15 days to acknowledge.',
  claims: [],
  passages: [],
  impact: [],
  artifactId: 'acme-first-party-claims-sop',
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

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

const renderPage = () => render(<WorkbenchPage />)
const askQuestion = (q: string) => {
  fireEvent.change(screen.getByLabelText('Question'), { target: { value: q } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
}

describe('WorkbenchPage (streaming)', () => {
  it('streams the timeline then renders the answer card', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        sseResponseOf([
          { type: 'route', complexity: 'cheap', signals: [] },
          { type: 'generate' },
          { type: 'verify', kept: 1, dropped: 0 },
          { type: 'card', result: answered },
          { type: 'done' },
        ]),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderPage()
    askQuestion('deadline?')
    expect(await screen.findByText('15 days to acknowledge.')).toBeDefined()
    expect(
      await screen.findByText(/How this answer was assembled/),
    ).toBeDefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/answer/stream',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ question: 'deadline?' }),
      }),
    )
  })

  it('renders a refusal card from a refused card event', async () => {
    const refused: AnswerResult = {
      kind: 'refused',
      question: 'q',
      reason: 'no_retrieval',
      route: { complexity: 'cheap', signals: [], iterations: 1 },
    }
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          sseResponseOf([
            { type: 'generate' },
            { type: 'card', result: refused },
            { type: 'done' },
          ]),
        ),
    )
    renderPage()
    askQuestion('unanswerable?')
    expect(await screen.findByText('No grounded answer')).toBeDefined()
  })

  it('shows a friendly message when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    )
    renderPage()
    askQuestion('deadline?')
    expect(
      await screen.findByText(
        'Could not reach the server. Check your connection and try again.',
      ),
    ).toBeDefined()
  })

  it('surfaces an in-band error with a retry that re-asks', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        sseResponseOf([{ type: 'error', message: 'Answering failed.' }]),
      )
      .mockResolvedValueOnce(
        sseResponseOf([{ type: 'card', result: answered }, { type: 'done' }]),
      )
    vi.stubGlobal('fetch', fetchMock)
    renderPage()
    askQuestion('deadline?')
    expect(await screen.findByText('Answering failed.')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('15 days to acknowledge.')).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

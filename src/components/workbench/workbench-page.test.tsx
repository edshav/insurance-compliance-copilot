// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { WorkbenchPage } from './workbench-page'
import type { AnswerCardPayload } from '#/workbench'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const answeredPayload: AnswerCardPayload = {
  kind: 'answered',
  question: 'deadline?',
  answer: '15 days to acknowledge.',
  claims: [],
  passages: [],
  impact: [],
  artifactId: 'acme-first-party-claims-sop',
  route: { complexity: 'cheap', signals: [], iterations: 1 },
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

const renderPage = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkbenchPage />
    </QueryClientProvider>,
  )

const askQuestion = (q: string) => {
  fireEvent.change(screen.getByLabelText('Question'), { target: { value: q } })
  fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
}

describe('WorkbenchPage', () => {
  it('posts the question and renders the answer card', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(answeredPayload))
    vi.stubGlobal('fetch', fetchMock)
    renderPage()
    askQuestion('deadline?')
    expect(await screen.findByText('15 days to acknowledge.')).toBeDefined()
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/answer',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ question: 'deadline?' }),
      }),
    )
  })

  it('renders a refusal card for a refused payload', async () => {
    const refused: AnswerCardPayload = {
      kind: 'refused',
      question: 'q',
      reason: 'no_retrieval',
      route: { complexity: 'cheap', signals: [], iterations: 1 },
    }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(refused)))
    renderPage()
    askQuestion('unanswerable?')
    expect(await screen.findByText('No grounded answer')).toBeDefined()
  })

  it('shows a friendly message when the network request fails', async () => {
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

  it('surfaces the server error message with a retry that re-posts', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ error: 'Answering failed.' }, 500))
      .mockResolvedValueOnce(jsonResponse(answeredPayload))
    vi.stubGlobal('fetch', fetchMock)
    renderPage()
    askQuestion('deadline?')
    expect(await screen.findByText('Answering failed.')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('15 days to acknowledge.')).toBeDefined()
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })
})

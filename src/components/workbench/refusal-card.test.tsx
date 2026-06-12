// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { RefusalCard } from './refusal-card'
import type { AnswerCardPayload } from '#/workbench'

afterEach(cleanup)

type Refused = Extract<AnswerCardPayload, { kind: 'refused' }>

const refused = (reason: Refused['reason'], detail?: string): Refused => ({
  kind: 'refused',
  question: 'q',
  reason,
  detail,
  route: { complexity: 'cheap', signals: [], iterations: 1 },
})

describe('RefusalCard', () => {
  it('renders per-reason copy', () => {
    render(<RefusalCard payload={refused('no_retrieval')} />)
    expect(
      screen.getByText('No passages were retrieved for this question.'),
    ).toBeDefined()
  })

  it('renders the detail and the route badge', () => {
    render(<RefusalCard payload={refused('model_refused', 'because')} />)
    expect(screen.getByText('because')).toBeDefined()
    expect(screen.getByText(/path: cheap/)).toBeDefined()
  })
})

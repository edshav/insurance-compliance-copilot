// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { PipelineStep } from '#/workbench'
import { AssemblyTimeline } from './assembly-timeline'

afterEach(cleanup)

const complexSteps: PipelineStep[] = [
  { type: 'route', complexity: 'complex', signals: ['multiple-sections'] },
  { type: 'plan', queries: 2 },
  { type: 'retrieve', round: 1, found: 6, total: 6 },
  { type: 'assess', sufficient: false, followups: 1 },
  { type: 'retrieve', round: 2, found: 3, total: 9 },
  { type: 'assess', sufficient: true, followups: 0 },
  { type: 'generate' },
  { type: 'verify', kept: 4, dropped: 1 },
]

describe('AssemblyTimeline', () => {
  it('collapses retrieve/assess rounds into one "Researching sources (N rounds)" line', () => {
    render(<AssemblyTimeline steps={complexSteps} status="streaming" />)
    expect(screen.getByText(/Researching sources \(2 rounds\)/)).toBeDefined()
    // not one line per round
    expect(screen.queryByText(/round 1/i)).toBeNull()
  })

  it('shows the verify line with grounded/dropped counts', () => {
    render(<AssemblyTimeline steps={complexSteps} status="streaming" />)
    expect(screen.getByText(/4 grounded, 1 dropped/)).toBeDefined()
  })

  it('collapses into a "How this answer was assembled" disclosure when done', () => {
    render(<AssemblyTimeline steps={complexSteps} status="done" />)
    expect(screen.getByText(/How this answer was assembled/)).toBeDefined()
  })

  it('renders even when only a generate step precedes a refusal (step-completion rule)', () => {
    // generate with no verify, status flipped to done by a refusal card — the
    // Generating line must not be stuck "active".
    render(<AssemblyTimeline steps={[{ type: 'generate' }]} status="done" />)
    expect(screen.getByText(/How this answer was assembled/)).toBeDefined()
    expect(screen.getByText(/Generating/)).toBeDefined()
  })

  it('uses singular "round" for a single-round (cheap) path', () => {
    const cheapSteps: PipelineStep[] = [
      { type: 'route', complexity: 'cheap', signals: [] },
      { type: 'retrieve', round: 1, found: 4, total: 4 },
      { type: 'generate' },
      { type: 'verify', kept: 3, dropped: 0 },
    ]
    render(<AssemblyTimeline steps={cheapSteps} status="streaming" />)
    expect(screen.getByText(/Researching sources \(1 round\)/)).toBeDefined()
    expect(screen.queryByText(/Researching sources \(1 rounds\)/)).toBeNull()
  })
})

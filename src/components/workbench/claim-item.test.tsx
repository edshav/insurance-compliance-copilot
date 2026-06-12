// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { ClaimItem } from './claim-item'
import type { CardClaim, CardPassage } from '#/workbench'

afterEach(cleanup)

const claim: CardClaim = {
  text: 'The insurer must acknowledge within 15 days.',
  citation: '10 CCR § 2695.5(e)(1)',
  quote: 'acknowledge notice of claim within fifteen days',
  chunkId: 'c1',
}

const passage: CardPassage = {
  chunkId: 'c1',
  citation: '10 CCR § 2695.5(e)(1)',
  heading: 'Duties upon receipt of communications',
  text: 'Upon receiving notice of claim, every insurer shall acknowledge notice of claim within fifteen days.',
  sourceUrl: 'https://law.test/c1',
}

describe('ClaimItem', () => {
  it('expands to the passage with the quote marked and a source link', () => {
    render(<ClaimItem claim={claim} passage={passage} />)
    fireEvent.click(screen.getByRole('button'))
    // the <mark> contains exactly the quote
    expect(
      screen.getByText('acknowledge notice of claim within fifteen days', {
        selector: 'mark',
      }),
    ).toBeDefined()
    expect(
      screen.getByText('Duties upon receipt of communications'),
    ).toBeDefined()
    expect(
      screen.getByRole('link', { name: /official text/i }).getAttribute('href'),
    ).toBe('https://law.test/c1')
  })

  it('degrades visibly when the quote is not in the passage', () => {
    render(
      <ClaimItem
        claim={{ ...claim, quote: 'text that is not present' }}
        passage={passage}
      />,
    )
    fireEvent.click(screen.getByRole('button'))
    expect(screen.getByText(/Cited quote:/)).toBeDefined()
  })

  it('renders without a collapsible when the passage is missing', () => {
    render(<ClaimItem claim={claim} passage={undefined} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(claim.text)).toBeDefined()
    expect(screen.getByText(claim.citation)).toBeDefined()
  })
})

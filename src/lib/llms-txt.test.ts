import { describe, expect, it } from 'vitest'
import { llmsTxt } from './llms-txt'

describe('llmsTxt', () => {
  const txt = llmsTxt({
    title: 'Insurance Compliance Copilot',
    description: 'Cited answers on California claims-handling law.',
    siteUrl: 'https://copilot.edshav.com',
    repoUrl: 'https://github.com/edshav/insurance-compliance-copilot',
  })

  it('opens with the title as an H1', () => {
    expect(txt.startsWith('# Insurance Compliance Copilot\n')).toBe(true)
  })

  it('summarizes the app in a blockquote', () => {
    expect(txt).toContain('> Cited answers on California claims-handling law.')
  })

  it('links the live app and the MCP endpoint', () => {
    expect(txt).toContain('(https://copilot.edshav.com)')
    expect(txt).toContain('(https://copilot.edshav.com/api/mcp)')
  })

  it('links the repo README and architecture docs', () => {
    const repo = 'https://github.com/edshav/insurance-compliance-copilot'
    expect(txt).toContain(`${repo}/blob/main/README.md`)
    expect(txt).toContain(`${repo}/blob/main/docs/architecture.md`)
  })

  it('ends with a single trailing newline', () => {
    expect(txt.endsWith('\n')).toBe(true)
    expect(txt.endsWith('\n\n')).toBe(false)
  })
})

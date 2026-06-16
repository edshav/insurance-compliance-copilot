import { describe, expect, it } from 'vitest'
import { structuredData } from './structured-data'

describe('structuredData', () => {
  const data = structuredData({
    title: 'Insurance Compliance Copilot',
    description: 'Cited answers on California claims-handling law.',
    url: 'https://copilot.edshav.com',
  })

  it('describes the app as a schema.org WebApplication', () => {
    expect(data['@context']).toBe('https://schema.org')
    expect(data['@type']).toBe('WebApplication')
    expect(data.name).toBe('Insurance Compliance Copilot')
    expect(data.description).toBe(
      'Cited answers on California claims-handling law.',
    )
    expect(data.url).toBe('https://copilot.edshav.com')
  })

  it('classifies it as a free business web application', () => {
    expect(data.applicationCategory).toBe('BusinessApplication')
    expect(data.operatingSystem).toBe('Any')
    expect(data.isAccessibleForFree).toBe(true)
  })

  it('attributes the app to a named author Person', () => {
    expect(data.author).toEqual({ '@type': 'Person', name: 'Eduard Shavyrko' })
  })

  it('allows overriding the author name', () => {
    const custom = structuredData({
      title: 'T',
      description: 'D',
      url: 'https://example.com',
      authorName: 'Ada Lovelace',
    })
    expect(custom.author).toEqual({ '@type': 'Person', name: 'Ada Lovelace' })
  })

  it('serializes to round-trippable JSON-LD', () => {
    const roundTripped = JSON.parse(JSON.stringify(data))
    expect(roundTripped).toEqual(data)
  })
})

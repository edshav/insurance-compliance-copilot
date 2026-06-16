import { describe, expect, it } from 'vitest'
import { seo } from './seo'

type MetaTag = {
  title?: string
  name?: string
  property?: string
  content?: string
}

const byName = (tags: MetaTag[], name: string) =>
  tags.find((t) => t.name === name)?.content
const byProperty = (tags: MetaTag[], property: string) =>
  tags.find((t) => t.property === property)?.content

describe('seo', () => {
  const full = seo({
    title: 'Insurance Compliance Copilot',
    description: 'Cited answers on California claims-handling law.',
    image: 'https://copilot.edshav.com/og-image.png',
    url: 'https://copilot.edshav.com',
  })

  it('emits the document title once', () => {
    const titles = full.filter((t) => 'title' in t)
    expect(titles).toEqual([{ title: 'Insurance Compliance Copilot' }])
  })

  it('emits description for meta, og, and twitter', () => {
    const desc = 'Cited answers on California claims-handling law.'
    expect(byName(full, 'description')).toBe(desc)
    expect(byProperty(full, 'og:description')).toBe(desc)
    expect(byName(full, 'twitter:description')).toBe(desc)
  })

  it('emits Open Graph core tags', () => {
    expect(byProperty(full, 'og:type')).toBe('website')
    expect(byProperty(full, 'og:title')).toBe('Insurance Compliance Copilot')
    expect(byProperty(full, 'og:site_name')).toBe(
      'Insurance Compliance Copilot',
    )
    expect(byProperty(full, 'og:url')).toBe('https://copilot.edshav.com')
  })

  it('emits a summary_large_image Twitter card', () => {
    expect(byName(full, 'twitter:card')).toBe('summary_large_image')
    expect(byName(full, 'twitter:title')).toBe('Insurance Compliance Copilot')
  })

  it('emits sized og:image + twitter:image with alt when an image is given', () => {
    const img = 'https://copilot.edshav.com/og-image.png'
    expect(byProperty(full, 'og:image')).toBe(img)
    expect(byName(full, 'twitter:image')).toBe(img)
    expect(byProperty(full, 'og:image:width')).toBe('1200')
    expect(byProperty(full, 'og:image:height')).toBe('630')
    expect(byProperty(full, 'og:image:alt')).toBe(
      'Insurance Compliance Copilot',
    )
  })

  it('allows a distinct og:site_name', () => {
    const tags = seo({ title: 'Page Title', siteName: 'My Site' })
    expect(byProperty(tags, 'og:title')).toBe('Page Title')
    expect(byProperty(tags, 'og:site_name')).toBe('My Site')
  })

  it('omits image and url tags when not provided', () => {
    const minimal = seo({ title: 'T', description: 'D' })
    expect(byProperty(minimal, 'og:image')).toBeUndefined()
    expect(byName(minimal, 'twitter:image')).toBeUndefined()
    expect(byProperty(minimal, 'og:image:width')).toBeUndefined()
    expect(byProperty(minimal, 'og:url')).toBeUndefined()
  })

  it('omits description tags when not provided', () => {
    const minimal = seo({ title: 'T' })
    expect(byName(minimal, 'description')).toBeUndefined()
    expect(byProperty(minimal, 'og:description')).toBeUndefined()
    expect(byName(minimal, 'twitter:description')).toBeUndefined()
  })
})

/** Build SEO + social-preview meta tags for a TanStack Start route `head()`.
 *
 *  Returns the document title plus description, Open Graph, and Twitter Card
 *  entries shaped for the `head().meta` array. `og:url` and `og:image` are
 *  emitted only when provided and MUST be absolute URLs — social scrapers
 *  (Facebook, LinkedIn, X, Slack) don't resolve relative paths. The image is
 *  declared as 1200x630 (the `summary_large_image` aspect). */
export interface SeoInput {
  /** Document + social-card title (also the `<title>`). */
  title: string
  /** Meta + Open Graph + Twitter description. */
  description?: string
  /** Absolute URL of a 1200x630 social-preview image. */
  image?: string
  /** Absolute canonical/`og:url` for the page. */
  url?: string
  /** `og:site_name`; defaults to `title`. */
  siteName?: string
}

export type SeoMeta =
  | { title: string }
  | { name: string; content: string }
  | { property: string; content: string }

export function seo({
  title,
  description,
  image,
  url,
  siteName,
}: SeoInput): SeoMeta[] {
  const tags: SeoMeta[] = [
    { title },
    { name: 'twitter:title', content: title },
    { name: 'twitter:card', content: 'summary_large_image' },
    { property: 'og:type', content: 'website' },
    { property: 'og:title', content: title },
    { property: 'og:site_name', content: siteName ?? title },
  ]

  if (description) {
    tags.push(
      { name: 'description', content: description },
      { name: 'twitter:description', content: description },
      { property: 'og:description', content: description },
    )
  }

  if (url) {
    tags.push({ property: 'og:url', content: url })
  }

  if (image) {
    tags.push(
      { name: 'twitter:image', content: image },
      { property: 'og:image', content: image },
      { property: 'og:image:width', content: '1200' },
      { property: 'og:image:height', content: '630' },
      { property: 'og:image:alt', content: title },
    )
  }

  return tags
}

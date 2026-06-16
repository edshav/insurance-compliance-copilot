/** Build a schema.org JSON-LD object describing the app for Generative Engine
 *  Optimization (GEO). Embedded in the document head as
 *  `<script type="application/ld+json">`, it gives AI systems (ChatGPT, Claude,
 *  Perplexity, Google AI) machine-readable identity, attribution, and category
 *  so they can accurately understand and cite the app.
 *
 *  Returns the plain object; the caller serializes it with `JSON.stringify`. */
export interface StructuredDataInput {
  /** Product name (`schema.org` `name`). */
  title: string
  /** One-line summary (`schema.org` `description`). */
  description: string
  /** Absolute canonical URL of the app. */
  url: string
  /** Attribution; defaults to the project author. */
  authorName?: string
}

export function structuredData({
  title,
  description,
  url,
  authorName = 'Eduard Shavyrko',
}: StructuredDataInput): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebApplication',
    name: title,
    description,
    url,
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Any',
    isAccessibleForFree: true,
    author: { '@type': 'Person', name: authorName },
  }
}

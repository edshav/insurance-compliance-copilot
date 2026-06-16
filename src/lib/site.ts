/** Canonical site identity, shared by the document head, the JSON-LD
 *  structured-data builder, and the `/llms.txt` route. One source of truth so a
 *  copy change can't drift across the SEO meta, the schema.org graph, and the
 *  LLM-facing guide. */

/** Absolute origin of the live deployment (no trailing slash). */
export const SITE_URL = 'https://copilot.edshav.com'

/** Public source repository — linked from `/llms.txt` for AI crawlers. */
export const REPO_URL = 'https://github.com/edshav/insurance-compliance-copilot'

/** Product + document title. */
export const SITE_TITLE = 'Insurance Compliance Copilot'

/** One-line description reused as the meta/OG/Twitter and schema.org summary. */
export const SITE_DESCRIPTION =
  "Citation-grounded copilot over California insurance claims-handling law — answers grounded in cited statute and regulation, or refused when the law doesn't support one."

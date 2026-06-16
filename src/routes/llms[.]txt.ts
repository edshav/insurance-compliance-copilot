import { createFileRoute } from '@tanstack/react-router'
import { llmsTxt } from '#/lib/llms-txt'
import { REPO_URL, SITE_DESCRIPTION, SITE_TITLE, SITE_URL } from '#/lib/site'

// GEO: a machine-readable guide for AI systems at /llms.txt (llmstxt.org). A
// dynamic server route — not a static public/ file — so the content stays a
// single source of truth with the head meta + JSON-LD via #/lib/site.
export const Route = createFileRoute('/llms.txt')({
  server: {
    handlers: {
      GET: () =>
        new Response(
          llmsTxt({
            title: SITE_TITLE,
            description: SITE_DESCRIPTION,
            siteUrl: SITE_URL,
            repoUrl: REPO_URL,
          }),
          {
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'public, max-age=3600',
            },
          },
        ),
    },
  },
})

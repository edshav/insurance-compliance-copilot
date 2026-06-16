import {
  HeadContent,
  Scripts,
  createRootRouteWithContext,
} from '@tanstack/react-router'
import { TanStackRouterDevtoolsPanel } from '@tanstack/react-router-devtools'
import { TanStackDevtools } from '@tanstack/react-devtools'

import TanStackQueryDevtools from '../integrations/tanstack-query/devtools'

import appCss from '../styles.css?url'

import { seo } from '../lib/seo'
import { SITE_DESCRIPTION, SITE_TITLE, SITE_URL } from '../lib/site'
import { structuredData } from '../lib/structured-data'

import type { QueryClient } from '@tanstack/react-query'

interface MyRouterContext {
  queryClient: QueryClient
}

const OG_IMAGE = `${SITE_URL}/og-image.png?v=20260615`

export const Route = createRootRouteWithContext<MyRouterContext>()({
  head: () => ({
    meta: [
      {
        charSet: 'utf-8',
      },
      {
        name: 'viewport',
        content: 'width=device-width, initial-scale=1',
      },
      ...seo({
        title: SITE_TITLE,
        description: SITE_DESCRIPTION,
        image: OG_IMAGE,
        url: SITE_URL,
      }),
      {
        name: 'apple-mobile-web-app-title',
        content: SITE_TITLE,
      },
    ],
    links: [
      {
        rel: 'stylesheet',
        href: appCss,
      },
      {
        rel: 'icon',
        type: 'image/png',
        sizes: '96x96',
        href: '/favicon/favicon-96x96.png?v=20260615',
      },
      {
        rel: 'icon',
        type: 'image/svg+xml',
        href: '/favicon/favicon.svg?v=20260615',
      },
      {
        rel: 'shortcut icon',
        href: '/favicon.ico?v=20260615',
      },
      {
        rel: 'apple-touch-icon',
        sizes: '180x180',
        href: '/favicon/apple-touch-icon.png?v=20260615',
      },
      {
        rel: 'manifest',
        href: '/favicon/site.webmanifest?v=20260615',
      },
      {
        rel: 'canonical',
        href: SITE_URL,
      },
    ],
    scripts: [
      {
        // GEO: schema.org JSON-LD so AI systems can accurately identify + cite the app.
        type: 'application/ld+json',
        children: JSON.stringify(
          structuredData({
            title: SITE_TITLE,
            description: SITE_DESCRIPTION,
            url: SITE_URL,
          }),
        ),
      },
    ],
  }),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <TanStackDevtools
          config={{
            position: 'bottom-right',
          }}
          plugins={[
            {
              name: 'Tanstack Router',
              render: <TanStackRouterDevtoolsPanel />,
            },
            TanStackQueryDevtools,
          ]}
        />
        <Scripts />
      </body>
    </html>
  )
}

import { createFileRoute } from '@tanstack/react-router'
import { Button } from '#/components/ui/button'

export const Route = createFileRoute('/')({ component: Home })

function Home() {
  return (
    <main className="mx-auto flex min-h-svh max-w-2xl flex-col items-start justify-center gap-6 p-8">
      <div className="space-y-2">
        <p className="text-sm font-semibold tracking-widest text-muted-foreground uppercase">
          Scaffold · TanStack Start (React) on Cloudflare Workers
        </p>
        <h1 className="text-4xl font-bold tracking-tight">
          Insurance Compliance Copilot
        </h1>
        <p className="text-muted-foreground text-lg">
          Citation-grounded regulatory-compliance copilot over public-domain US
          insurance law. Retrieval, evals, and the agent-native review workbench
          land in M1–M3.
        </p>
      </div>
      <Button>Get started</Button>
    </main>
  )
}

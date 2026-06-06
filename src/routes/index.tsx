import { createFileRoute } from '@tanstack/solid-router'
import { Button } from '@kobalte/core/button'

export const Route = createFileRoute('/')({ component: Home })

function Home() {
  return (
    <div class="mx-auto max-w-2xl p-8">
      <h1 class="text-4xl font-bold tracking-tight">Insurance Compliance Copilot</h1>
      <p class="mt-4 text-lg text-slate-600">
        Citation-grounded regulatory-compliance copilot over California claims-handling
        law. Scaffold online — TanStack Start (Solid) on Cloudflare Workers.
      </p>
      {/* Smoke test: a Kobalte primitive styled with Tailwind v4 native data-[] variants
          (no @kobalte/tailwindcss plugin — it is Tailwind v3-only; see DECISIONS.md D15). */}
      <Button class="mt-6 inline-flex rounded-md bg-slate-900 px-4 py-2 font-medium text-white transition-colors hover:bg-slate-700 data-[disabled]:opacity-50">
        Kobalte + Tailwind v4 OK
      </Button>
    </div>
  )
}

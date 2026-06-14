// src/components/workbench/assembly-timeline.tsx
import { Check, Loader2 } from 'lucide-react'
import type { PipelineStep } from '#/workbench'
import type { StreamStatus } from './use-answer-stream'

type Line = { key: string; label: string }

/** Project the raw step events into display lines, collapsing the loop's
 *  retrieve/assess rounds into a single "Researching sources (N rounds)" line so
 *  the complex path doesn't flash a row per round. */
function toLines(steps: PipelineStep[]): Line[] {
  const lines: Line[] = []
  let rounds = 0
  for (const s of steps) {
    switch (s.type) {
      case 'route': {
        const signals = s.signals.length > 0 ? ` · ${s.signals.join(', ')}` : ''
        lines.push({
          key: 'route',
          label: `Routed — ${s.complexity}${signals}`,
        })
        break
      }
      case 'plan':
        lines.push({ key: 'plan', label: `Planned ${s.queries} sub-queries` })
        break
      case 'retrieve':
        rounds = s.round
        break
      case 'assess':
        // folded into the research line; the round count is what the user needs
        break
      case 'generate':
        lines.push({ key: 'generate', label: 'Generating answer' })
        break
      case 'verify':
        lines.push({
          key: 'verify',
          label: `Verified — ${s.kept} grounded, ${s.dropped} dropped`,
        })
        break
    }
  }
  if (rounds > 0) {
    // insert the research line right after route/plan (before generate/verify)
    const insertAt = lines.findIndex(
      (l) => l.key === 'generate' || l.key === 'verify',
    )
    const research: Line = {
      key: 'research',
      label: `Researching sources (${rounds} ${rounds === 1 ? 'round' : 'rounds'})`,
    }
    if (insertAt === -1) lines.push(research)
    else lines.splice(insertAt, 0, research)
  }
  return lines
}

function Row({ label, state }: { label: string; state: 'done' | 'active' }) {
  const Icon = state === 'active' ? Loader2 : Check
  return (
    <li className="flex items-center gap-2 text-sm">
      <Icon
        className={
          'size-4 shrink-0 ' +
          (state === 'active'
            ? 'animate-spin text-foreground'
            : 'text-emerald-600 dark:text-emerald-400')
        }
        aria-hidden
      />
      <span>{label}</span>
    </li>
  )
}

/** The live assembly timeline. While `streaming`, the last line shows an active
 *  spinner (step-completion rule: a step is active only until a later event —
 *  including the terminal card that flips status away from `streaming` — arrives).
 *  Once not streaming, it collapses into a provenance disclosure. */
export function AssemblyTimeline({
  steps,
  status,
}: {
  steps: PipelineStep[]
  status: StreamStatus
}) {
  const lines = toLines(steps)
  if (lines.length === 0) return null
  const lastActive = status === 'streaming' ? lines.length - 1 : -1

  const list = (
    <ul className="space-y-1.5">
      {lines.map((l, i) => (
        <Row
          key={l.key}
          label={l.label}
          state={i === lastActive ? 'active' : 'done'}
        />
      ))}
    </ul>
  )

  if (status === 'streaming') {
    return (
      <div
        className="rounded-lg border bg-muted/30 p-4"
        aria-live="polite"
        aria-busy="true"
      >
        <p className="mb-2 text-xs font-medium text-muted-foreground">
          Assembling answer
        </p>
        {list}
      </div>
    )
  }

  return (
    <details className="rounded-lg border bg-muted/20 px-4 py-2 text-muted-foreground">
      <summary className="cursor-pointer text-xs font-medium">
        How this answer was assembled ({lines.length} steps)
      </summary>
      <div className="pt-3">{list}</div>
    </details>
  )
}

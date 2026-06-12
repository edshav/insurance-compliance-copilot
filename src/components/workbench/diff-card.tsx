import { ChevronRight, ExternalLink } from 'lucide-react'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#/components/ui/collapsible'
import type { ConformanceStatus, DiffCardPayload } from '#/workbench'

const STATUS_LABEL: Record<ConformanceStatus, string> = {
  conflict: 'Conflict',
  conforms: 'Conforms',
  not_assessed: 'Not assessed',
}

const STATUS_CLASS: Record<ConformanceStatus, string> = {
  conflict: 'border-destructive/40 bg-destructive/10 text-destructive',
  conforms:
    'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400',
  not_assessed: 'border-border bg-muted text-muted-foreground',
}

/** The reviewable change: word-level diff with semantic <del>/<ins>. */
function TextDiff({ segments }: { segments: DiffCardPayload['textDiff'] }) {
  return (
    <p className="text-sm leading-relaxed">
      {segments.map((s, i) => {
        // Separator space stays OUTSIDE del/ins so each element holds exactly
        // the changed words (cleaner semantics and screen-reader output).
        const space = i > 0 ? ' ' : ''
        if (s.type === 'del') {
          return (
            <span key={i}>
              {space}
              <del className="rounded-sm bg-destructive/10 px-0.5 text-destructive">
                {s.text}
              </del>
            </span>
          )
        }
        if (s.type === 'ins') {
          return (
            <span key={i}>
              {space}
              <ins className="rounded-sm bg-emerald-600/15 px-0.5 no-underline text-emerald-700 dark:text-emerald-400">
                {s.text}
              </ins>
            </span>
          )
        }
        return (
          <span key={i}>
            {space}
            {s.text}
          </span>
        )
      })}
    </p>
  )
}

/**
 * The HITL diff surface (D6): the proposed minimal change to one register
 * clause, its status transition, the agent's rationale, and the law it is
 * grounded in — with explicit accept/reject. Purely presentational; the
 * payload is assembled server-side and the decision callbacks own the write.
 */
export function DiffCard({
  payload,
  onAccept,
  onReject,
  deciding,
}: {
  payload: DiffCardPayload
  onAccept: () => void
  onReject: () => void
  deciding: boolean
}) {
  const { diff } = payload
  return (
    <div className="space-y-3 rounded-md border border-primary/30 bg-primary/5 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">
          Proposed fix — {payload.clauseRef}
        </span>
        <span className="flex items-center gap-1">
          <Badge variant="outline" className={STATUS_CLASS[diff.before.status]}>
            {STATUS_LABEL[diff.before.status]}
          </Badge>
          <span aria-hidden className="text-xs text-muted-foreground">
            →
          </span>
          <Badge variant="outline" className={STATUS_CLASS[diff.after.status]}>
            {STATUS_LABEL[diff.after.status]}
          </Badge>
        </span>
      </div>
      <TextDiff segments={payload.textDiff} />
      <p className="text-sm text-muted-foreground">
        <span className="font-medium">Why:</span> {diff.rationale}
      </p>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">Grounded in:</span>
        {payload.citations.map((c) => (
          <a
            key={c.citation}
            href={c.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-primary underline-offset-4 hover:underline"
          >
            {c.citation} <ExternalLink className="size-3" aria-hidden />
          </a>
        ))}
      </div>
      {payload.lawPassages.length > 0 ? (
        <Collapsible className="rounded-md border bg-background">
          <CollapsibleTrigger className="group flex w-full items-center gap-2 p-2 text-left text-xs font-medium">
            <ChevronRight
              className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90"
              aria-hidden
            />
            Show the law text ({payload.lawPassages.length}{' '}
            {payload.lawPassages.length === 1 ? 'passage' : 'passages'})
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3 border-t p-3">
            {payload.lawPassages.map((p) => (
              <div key={p.chunkId} className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  {p.citation}
                  {p.heading ? ` — ${p.heading}` : ''}
                </p>
                <p className="text-sm whitespace-pre-wrap">{p.text}</p>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
      ) : null}
      <div className="flex gap-2">
        <Button size="sm" onClick={onAccept} disabled={deciding}>
          Accept — write to register
        </Button>
        <Button
          size="sm"
          variant="outline"
          onClick={onReject}
          disabled={deciding}
        >
          Reject
        </Button>
      </div>
    </div>
  )
}

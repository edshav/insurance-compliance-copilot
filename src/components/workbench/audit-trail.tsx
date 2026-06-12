import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, ChevronRight, XCircle } from 'lucide-react'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#/components/ui/collapsible'
import { wordDiff } from '#/workbench'
import type { AuditRecord, AuditTrailResponse } from '#/workbench'
import { TextDiff } from './text-diff-view'

async function fetchTrail(
  artifactId: string,
  rowId: string,
): Promise<AuditRecord[]> {
  const qs = new URLSearchParams({ artifactId, rowId }).toString()
  const res = await fetch(`/api/audit?${qs}`)
  if (!res.ok) throw new Error('Could not load the decision history.')
  return ((await res.json()) as AuditTrailResponse).records
}

/** Render the ISO timestamp in the viewer's locale; fall back to the raw value
 *  if it is unparseable rather than showing "Invalid Date". */
function formatStamp(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString()
}

function AuditEntry({ record }: { record: AuditRecord }) {
  const { diff, decision, createdAt } = record
  const accepted = decision === 'accept'
  return (
    <li className="space-y-1 rounded-md border bg-background p-2">
      <p className="flex flex-wrap items-center gap-2 text-xs font-medium">
        {accepted ? (
          <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-3.5" aria-hidden />
            Accepted
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <XCircle className="size-3.5" aria-hidden />
            Rejected
          </span>
        )}
        <span className="text-muted-foreground">
          · {formatStamp(createdAt)}
        </span>
      </p>
      <TextDiff
        segments={wordDiff(diff.before.clauseText, diff.after.clauseText)}
      />
      <p className="text-xs text-muted-foreground">
        <span className="font-medium">Why:</span> {diff.rationale}
      </p>
    </li>
  )
}

/**
 * The append-only decision history for one register row (D6, killer-action
 * step 6): every human accept/reject of a proposed diff, newest first. Lazy —
 * fetches on first expand; a fresh decision is prepended into this query's cache
 * by ProposeFix, so it appears without a refetch.
 */
export function AuditTrail({
  artifactId,
  rowId,
}: {
  artifactId: string
  rowId: string
}) {
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: ['audit', artifactId, rowId],
    queryFn: () => fetchTrail(artifactId, rowId),
    enabled: open,
  })
  const records = query.data ?? []
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="rounded-md border"
    >
      <CollapsibleTrigger className="group flex w-full items-center gap-2 p-2 text-left text-xs font-medium">
        <ChevronRight
          className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden
        />
        Decision history{query.isSuccess ? ` (${records.length})` : ''}
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 border-t p-2">
        {query.isPending ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : query.isError ? (
          <p className="text-xs text-destructive">
            Could not load the decision history.
          </p>
        ) : records.length === 0 ? (
          <p className="text-xs text-muted-foreground">No decisions yet.</p>
        ) : (
          <ul className="space-y-2">
            {records.map((r) => (
              <AuditEntry key={r.id} record={r} />
            ))}
          </ul>
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

import { useMutation } from '@tanstack/react-query'
import { AlertCircle, CheckCircle2 } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Badge } from '#/components/ui/badge'
import { Button } from '#/components/ui/button'
import { Skeleton } from '#/components/ui/skeleton'
import { DiffCard } from './diff-card'
import type { ClauseDiff, DecideResponse, ProposeResponse } from '#/workbench'

async function readJsonOrThrow<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string
    } | null
    throw new Error(body?.error ?? `Request failed (${res.status})`)
  }
  return (await res.json()) as T
}

async function postPropose(target: {
  artifactId: string
  rowId: string
}): Promise<ProposeResponse> {
  let res: Response
  try {
    res = await fetch('/api/propose', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(target),
    })
  } catch {
    throw new Error(
      'Could not reach the server. Check your connection and try again.',
    )
  }
  return readJsonOrThrow<ProposeResponse>(res)
}

async function postDecide(req: {
  decision: 'accept' | 'reject'
  diff: ClauseDiff
}): Promise<DecideResponse> {
  let res: Response
  try {
    res = await fetch('/api/decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(req),
    })
  } catch {
    throw new Error(
      'Could not reach the server. Check your connection and try again.',
    )
  }
  return readJsonOrThrow<DecideResponse>(res)
}

/**
 * The HITL flow for one conflicted register row: propose → review the diff →
 * accept (write) or reject (write nothing). Owns the two mutations; DiffCard
 * stays presentational. Terminal states are explicit — the accept confirmation
 * shows exactly what the register now says.
 */
export function ProposeFix({
  artifactId,
  rowId,
}: {
  artifactId: string
  rowId: string
}) {
  const propose = useMutation({ mutationFn: postPropose })
  const decide = useMutation({ mutationFn: postDecide })

  const retry = () => {
    decide.reset()
    propose.mutate({ artifactId, rowId })
  }

  if (decide.isSuccess) {
    if (decide.data.applied && decide.data.row) {
      return (
        <div className="space-y-2 rounded-md border border-emerald-600/40 bg-emerald-600/10 p-3">
          <p className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
            <CheckCircle2 className="size-4" aria-hidden />
            Change written to the register.
          </p>
          <p className="text-sm">{decide.data.row.clauseText}</p>
          <Badge
            variant="outline"
            className="border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400"
          >
            Conforms
          </Badge>
        </div>
      )
    }
    return (
      <p className="rounded-md border bg-muted/50 p-3 text-sm text-muted-foreground">
        Rejected — nothing was written.
      </p>
    )
  }

  if (decide.isError) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="size-4" aria-hidden />
        <AlertTitle>Decision not recorded</AlertTitle>
        <AlertDescription className="flex items-center justify-between gap-2">
          <span>{decide.error.message}</span>
          <Button variant="outline" size="sm" onClick={retry}>
            Propose a fresh fix
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  if (propose.isPending) {
    return (
      <div aria-busy="true" className="space-y-2 rounded-md border p-3">
        <p className="text-sm text-muted-foreground">
          Drafting a conforming revision…
        </p>
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-4 w-1/2" />
      </div>
    )
  }

  if (propose.isError) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="size-4" aria-hidden />
        <AlertTitle>No fix proposed</AlertTitle>
        <AlertDescription className="flex items-center justify-between gap-2">
          <span>{propose.error.message}</span>
          <Button variant="outline" size="sm" onClick={retry}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    )
  }

  if (propose.isSuccess) {
    if (propose.data.kind === 'no_proposal') {
      return (
        <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/50 p-3">
          <span className="text-sm text-muted-foreground">
            The agent couldn&apos;t draft a usable revision (
            {propose.data.reason === 'unchanged'
              ? 'it proposed no change'
              : 'its output failed the checks'}
            ).
          </span>
          <Button variant="outline" size="sm" onClick={retry}>
            Try again
          </Button>
        </div>
      )
    }
    const payload = propose.data
    return (
      <DiffCard
        payload={payload}
        deciding={decide.isPending}
        onAccept={() =>
          decide.mutate({ decision: 'accept', diff: payload.diff })
        }
        onReject={() =>
          decide.mutate({ decision: 'reject', diff: payload.diff })
        }
      />
    )
  }

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => propose.mutate({ artifactId, rowId })}
    >
      Propose fix
    </Button>
  )
}

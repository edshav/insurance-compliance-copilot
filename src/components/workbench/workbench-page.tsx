import { useMutation } from '@tanstack/react-query'
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Button } from '#/components/ui/button'
import { Card, CardContent } from '#/components/ui/card'
import { Skeleton } from '#/components/ui/skeleton'
import { AnswerCard } from './answer-card'
import { QuestionForm } from './question-form'
import { RefusalCard } from './refusal-card'
import type { AnswerCardPayload } from '#/workbench'

async function postQuestion(question: string): Promise<AnswerCardPayload> {
  let res: Response
  try {
    res = await fetch('/api/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question }),
    })
  } catch {
    throw new Error(
      'Could not reach the server. Check your connection and try again.',
    )
  }
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as {
      error?: string
    } | null
    throw new Error(body?.error ?? `Request failed (${res.status})`)
  }
  return (await res.json()) as AnswerCardPayload
}

/** The M2 review-workbench ask surface: question in, one non-streamed card out
 *  (streaming is M3, D17). Renders the four states: idle / loading / card
 *  (answered or refused) / retryable error. */
export function WorkbenchPage() {
  const ask = useMutation({ mutationFn: postQuestion })
  return (
    <main className="mx-auto flex min-h-svh max-w-3xl flex-col gap-6 p-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold tracking-tight">
          Insurance Compliance Copilot
        </h1>
        <p className="text-sm text-muted-foreground">
          Ask about California claims-handling law — answers are grounded in
          cited statute and regulation passages, or refused when the retrieved
          law doesn&apos;t support one.
        </p>
      </header>
      <QuestionForm onAsk={(q) => ask.mutate(q)} pending={ask.isPending} />
      {ask.isPending ? (
        <Card aria-busy="true">
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Consulting the regulations…
            </p>
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-24 w-full" />
          </CardContent>
        </Card>
      ) : null}
      {ask.isError ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" aria-hidden />
          <AlertTitle>Something went wrong</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{ask.error.message}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                ask.variables !== undefined && ask.mutate(ask.variables)
              }
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {ask.isSuccess ? (
        ask.data.kind === 'answered' ? (
          <AnswerCard payload={ask.data} />
        ) : (
          <RefusalCard payload={ask.data} />
        )
      ) : null}
    </main>
  )
}

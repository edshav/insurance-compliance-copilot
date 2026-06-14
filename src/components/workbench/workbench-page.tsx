import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { Button } from '#/components/ui/button'
import { AnswerCard } from './answer-card'
import { AssemblyTimeline } from './assembly-timeline'
import { QuestionForm } from './question-form'
import { RefusalCard } from './refusal-card'
import { useAnswerStream } from './use-answer-stream'

/** The M3 review-workbench ask surface: question in, a LIVE pipeline timeline
 *  while the answer assembles (D28 step-event streaming), then the verified card
 *  whole (answered or refused). Renders idle / streaming+timeline / card +
 *  provenance / retryable error. */
export function WorkbenchPage() {
  const stream = useAnswerStream()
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
      <QuestionForm
        onAsk={stream.ask}
        pending={stream.status === 'streaming'}
      />
      {stream.steps.length > 0 ? (
        <AssemblyTimeline steps={stream.steps} status={stream.status} />
      ) : null}
      {stream.status === 'error' ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" aria-hidden />
          <AlertTitle>Something went wrong</AlertTitle>
          <AlertDescription className="flex items-center justify-between gap-2">
            <span>{stream.error}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() =>
                stream.lastQuestion !== null && stream.ask(stream.lastQuestion)
              }
            >
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
      {stream.status === 'done' && stream.card !== null ? (
        stream.card.kind === 'answered' ? (
          <AnswerCard payload={stream.card} />
        ) : (
          <RefusalCard payload={stream.card} />
        )
      ) : null}
    </main>
  )
}

import { ShieldQuestion } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '#/components/ui/alert'
import { RouteBadge } from './route-badge'
import type { AnswerCardPayload } from '#/workbench'

type RefusedPayload = Extract<AnswerCardPayload, { kind: 'refused' }>

const REASON_COPY: Record<RefusedPayload['reason'], string> = {
  no_retrieval: 'No passages were retrieved for this question.',
  below_relevance_floor:
    'Nothing retrieved was relevant enough to answer safely.',
  model_refused: 'The retrieved law does not answer this question.',
  no_verified_claims:
    'No claim could be verified against the retrieved passages.',
}

/** A refusal is centerpiece behavior, not an error: rendered first-class,
 *  neutral tone, with the same route provenance an answer gets. */
export function RefusalCard({ payload }: { payload: RefusedPayload }) {
  return (
    <Alert>
      <ShieldQuestion className="size-4" aria-hidden />
      <AlertTitle className="flex items-center justify-between gap-2">
        No grounded answer
        <RouteBadge route={payload.route} />
      </AlertTitle>
      <AlertDescription className="space-y-1">
        <p>{REASON_COPY[payload.reason]}</p>
        {payload.detail ? (
          <p className="text-muted-foreground">{payload.detail}</p>
        ) : null}
        <p className="text-muted-foreground">
          The copilot refuses rather than guessing when retrieval doesn&apos;t
          support an answer.
        </p>
      </AlertDescription>
    </Alert>
  )
}

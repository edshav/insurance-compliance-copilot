import { Card, CardContent, CardHeader, CardTitle } from '#/components/ui/card'
import { ClaimItem } from './claim-item'
import { ImpactPanel } from './impact-panel'
import { RouteBadge } from './route-badge'
import type { AnswerCardPayload } from '#/workbench'

type AnsweredPayload = Extract<AnswerCardPayload, { kind: 'answered' }>

/** The generative-UI answer card: grounded answer, verified claims (each
 *  expandable to its cited passage + source link), and the impact view. Purely
 *  presentational — the payload is assembled server-side (D23). */
export function AnswerCard({ payload }: { payload: AnsweredPayload }) {
  const passageById = new Map(payload.passages.map((p) => [p.chunkId, p]))
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-start justify-between gap-2 text-base">
          <span>&ldquo;{payload.question}&rdquo;</span>
          <RouteBadge route={payload.route} />
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-sm leading-relaxed">{payload.answer}</p>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Claims</h3>
          {payload.claims.map((claim, i) => (
            <ClaimItem
              key={`${claim.chunkId}-${i}`}
              claim={claim}
              passage={passageById.get(claim.chunkId)}
            />
          ))}
        </section>
        <section className="space-y-2">
          <h3 className="text-sm font-semibold">
            Impact — affected SOP clauses
          </h3>
          <ImpactPanel
            artifactId={payload.artifactId}
            impact={payload.impact}
          />
        </section>
      </CardContent>
    </Card>
  )
}

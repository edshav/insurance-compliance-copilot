import { Badge } from '#/components/ui/badge'
import { AuditTrail } from './audit-trail'
import { ProposeFix } from './propose-fix'
import type { ImpactRow } from '#/workbench'
import { STATUS_CLASS, STATUS_LABEL } from './status'

const PRECISION_LABEL: Record<
  ImpactRow['matches'][number]['precision'],
  string
> = {
  exact: 'exact',
  'claim-narrower': 'cited law is narrower',
  'claim-broader': 'cited law is broader',
}

/** Which SOP clauses the answer's cited law touches; rows arrive pre-sorted
 *  (conflicts first) from matchImpact. Conflict rows carry the HITL entry
 *  point: ProposeFix targets the row in the live register by id, so the diff
 *  is computed against current state, not this answer-time snapshot. */
export function ImpactPanel({
  artifactId,
  impact,
}: {
  artifactId: string
  impact: ImpactRow[]
}) {
  if (impact.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        No register clauses are mapped to the cited sections.
      </p>
    )
  }
  return (
    <ul className="space-y-3">
      {impact.map((row) => (
        <li key={row.rowId} className="rounded-md border p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{row.clauseRef}</span>
            <Badge variant="outline" className={STATUS_CLASS[row.status]}>
              {STATUS_LABEL[row.status]}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            &ldquo;{row.clauseText}&rdquo;
          </p>
          <ul className="mt-2 space-y-0.5">
            {row.matches.map((m, i) => (
              <li key={i} className="text-xs text-muted-foreground">
                matched: {m.claimCitation} ↔ {m.controllingCitation} (
                {PRECISION_LABEL[m.precision]})
              </li>
            ))}
          </ul>
          {row.status === 'conflict' ? (
            <div className="mt-3 space-y-2">
              <ProposeFix artifactId={artifactId} rowId={row.rowId} />
              <AuditTrail artifactId={artifactId} rowId={row.rowId} />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  )
}

import type { AnswerResult, ProposalResult } from '#/workbench'
import type { AuditRecord, ComplianceRegister } from '#/artifact'

export function summarizeAnswer(r: AnswerResult): string {
  if (r.kind === 'refused') {
    return `REFUSED (${r.reason})${r.detail ? `: ${r.detail}` : ''}`
  }
  const cites = [...new Set(r.claims.map((c) => c.citation))].join('; ')
  const impacted = r.impact
    .map((row) => `${row.clauseRef} [${row.status}]`)
    .join(', ')
  return `${r.answer}\n\nCitations: ${cites || '(none)'}\nImpacted clauses: ${impacted || '(none)'}`
}

export function summarizeRegister(reg: ComplianceRegister): string {
  return reg.rows
    .map((row) => `${row.id} · ${row.clauseRef} · ${row.status}`)
    .join('\n')
}

export function summarizeProposal(r: ProposalResult): string {
  if (r.kind === 'no_proposal') return `No proposal (${r.reason}).`
  const cites = r.citations.map((c) => c.citation).join('; ')
  return `${r.clauseRef}\n- before: ${r.diff.before.clauseText}\n+ after:  ${r.diff.after.clauseText}\nWhy: ${r.diff.rationale}\nGrounded in: ${cites}`
}

export function summarizeAudit(records: AuditRecord[]): string {
  if (records.length === 0) return 'No decisions recorded.'
  return records
    .map(
      (rec) =>
        `${rec.decision === 'accept' ? '✓ accepted' : '✗ rejected'} · ${rec.createdAt} · ${rec.diff.before.clauseText} → ${rec.diff.after.clauseText}`,
    )
    .join('\n')
}

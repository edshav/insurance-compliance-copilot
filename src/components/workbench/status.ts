// Conformance-status badge presentation — shared by DiffCard, ImpactPanel,
// and ProposeFix so a label change or new status value is one edit.
import type { ConformanceStatus } from '#/workbench'

export const STATUS_LABEL: Record<ConformanceStatus, string> = {
  conflict: 'Conflict',
  conforms: 'Conforms',
  not_assessed: 'Not assessed',
}

export const STATUS_CLASS: Record<ConformanceStatus, string> = {
  conflict: 'border-destructive/40 bg-destructive/10 text-destructive',
  conforms:
    'border-emerald-600/40 bg-emerald-600/10 text-emerald-700 dark:text-emerald-400',
  not_assessed: 'border-border bg-muted text-muted-foreground',
}

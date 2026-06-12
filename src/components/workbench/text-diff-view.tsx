import type { DiffSegment } from '#/workbench'

/** Word-level diff with semantic <del>/<ins> — shared by DiffCard and AuditTrail
 *  so the del/ins toning stays a single edit. The separator space stays OUTSIDE
 *  del/ins so each element holds exactly the changed words. */
export function TextDiff({ segments }: { segments: DiffSegment[] }) {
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

import { Badge } from '#/components/ui/badge'
import type { CardRoute } from '#/workbench'

/** The route provenance chip: which gate path answered, why, in how many
 *  retrieve rounds — the demo's cost-story surface (D3). */
export function RouteBadge({ route }: { route: CardRoute }) {
  const rounds = `${route.iterations} ${route.iterations === 1 ? 'round' : 'rounds'}`
  const signals =
    route.signals.length > 0 ? ` · ${route.signals.join(', ')}` : ''
  return (
    <Badge variant="outline" className="shrink-0 font-normal">
      path: {route.complexity}
      {signals} · {rounds}
    </Badge>
  )
}

import { ChevronRight, ExternalLink } from 'lucide-react'
import { Badge } from '#/components/ui/badge'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '#/components/ui/collapsible'
import type { CardClaim, CardPassage } from '#/workbench'

/** The verified quote is a verbatim substring of the passage body (the verifier
 *  snaps it to the exact source span), so plain indexOf is exact. Degrade
 *  visibly if it ever isn't: unhighlighted passage + the quote beneath. */
function PassageWithQuote({ text, quote }: { text: string; quote: string }) {
  const idx = text.indexOf(quote)
  if (idx === -1) {
    return (
      <div className="space-y-2">
        <p className="text-sm whitespace-pre-wrap">{text}</p>
        <p className="text-sm italic">Cited quote: &ldquo;{quote}&rdquo;</p>
      </div>
    )
  }
  return (
    <p className="text-sm whitespace-pre-wrap">
      {text.slice(0, idx)}
      <mark className="rounded-sm bg-amber-200/70 px-0.5 dark:bg-amber-400/30">
        {quote}
      </mark>
      {text.slice(idx + quote.length)}
    </p>
  )
}

/** One verified claim; expands to its cited passage + official source link.
 *  `passage` can be undefined only if a claim's chunkId is missing from the
 *  evidence set (shouldn't happen by construction) — never drop the claim. */
export function ClaimItem({
  claim,
  passage,
}: {
  claim: CardClaim
  passage: CardPassage | undefined
}) {
  if (!passage) {
    return (
      <div className="flex items-start justify-between gap-2 rounded-md border p-3">
        <span className="text-sm">{claim.text}</span>
        <Badge variant="secondary" className="shrink-0">
          {claim.citation}
        </Badge>
      </div>
    )
  }
  return (
    <Collapsible className="rounded-md border">
      <CollapsibleTrigger className="group flex w-full items-start justify-between gap-2 p-3 text-left">
        <span className="flex items-start gap-2 text-sm">
          <ChevronRight
            className="mt-0.5 size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90"
            aria-hidden
          />
          {claim.text}
        </span>
        <Badge variant="secondary" className="shrink-0">
          {claim.citation}
        </Badge>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-2 border-t p-3">
        {passage.heading ? (
          <p className="text-xs font-medium text-muted-foreground">
            {passage.heading}
          </p>
        ) : null}
        <PassageWithQuote text={passage.text} quote={claim.quote} />
        <a
          href={passage.sourceUrl}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
        >
          official text <ExternalLink className="size-3" aria-hidden />
        </a>
      </CollapsibleContent>
    </Collapsible>
  )
}

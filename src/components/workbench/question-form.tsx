import { useState } from 'react'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'

/** Sample chips from the fixture domain; the second trips the complex route
 *  (two section tokens → `multiple-sections`) so the route badge demos both paths.
 *  It is phrased additively ("what deadlines do…"), not as a comparison — a
 *  comparison framing tends to over-refuse (the Cluster-C entailment residual,
 *  see TECH_DEBT.md), so we avoid seeding a chip that lands on a refusal. */
const SAMPLES = [
  'Within how many calendar days must an insurer acknowledge notice of a claim?',
  'What deadlines do sections 2695.5 and 2695.7 set for handling a claim?',
]

export function QuestionForm({
  onAsk,
  pending,
}: {
  onAsk: (question: string) => void
  pending: boolean
}) {
  const [question, setQuestion] = useState('')
  const ask = (q: string) => {
    const trimmed = q.trim()
    if (trimmed.length === 0 || pending) return
    onAsk(trimmed)
  }
  return (
    <div className="space-y-3">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          ask(question)
        }}
      >
        <Input
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about California claims-handling law…"
          maxLength={500}
          aria-label="Question"
        />
        <Button
          type="submit"
          disabled={pending || question.trim().length === 0}
        >
          Ask
        </Button>
      </form>
      <div className="flex flex-wrap gap-2">
        {SAMPLES.map((s) => (
          <Button
            key={s}
            type="button"
            variant="outline"
            size="xs"
            disabled={pending}
            className="h-auto min-h-6 w-full max-w-full justify-start py-1 text-left leading-snug whitespace-normal sm:w-auto"
            onClick={() => {
              setQuestion(s)
              ask(s)
            }}
          >
            {s}
          </Button>
        ))}
      </div>
    </div>
  )
}

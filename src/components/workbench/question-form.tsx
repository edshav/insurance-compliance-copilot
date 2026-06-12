import { useState } from 'react'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'

/** Sample chips from the fixture domain; the second trips the complex route
 *  (two section tokens + "compare") so the route badge demos both paths. */
const SAMPLES = [
  'Within how many calendar days must an insurer acknowledge notice of a claim?',
  'Compare the acknowledgement deadline in 2695.5 with the decision deadline in 2695.7.',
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
            className="max-w-full whitespace-normal text-left"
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

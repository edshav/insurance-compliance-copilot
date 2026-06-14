// src/components/workbench/use-answer-stream.ts
import { useCallback, useRef, useState } from 'react'
import { createSseDecoder } from '#/shared'
import type { AnswerResult, PipelineStep, StreamEvent } from '#/workbench'

export type StreamStatus = 'idle' | 'streaming' | 'done' | 'error'

export type AnswerStream = {
  ask: (question: string) => void
  status: StreamStatus
  steps: PipelineStep[]
  card: AnswerResult | null
  error: string | null
  lastQuestion: string | null
}

const PIPELINE_TYPES = new Set([
  'route',
  'plan',
  'retrieve',
  'assess',
  'generate',
  'verify',
])
const TRUNCATED = 'The answer stream ended unexpectedly. Please retry.'
const UNREACHABLE =
  'Could not reach the server. Check your connection and try again.'

/** Drive POST /api/answer/stream: accumulate step events into a live timeline,
 *  apply the terminal contract (exactly one of done|error; EOF without either =
 *  truncation), and ignore unknown event types (forward compatibility). The
 *  `card` event is authoritative regardless of which steps arrived. */
export function useAnswerStream(): AnswerStream {
  const [status, setStatus] = useState<StreamStatus>('idle')
  const [steps, setSteps] = useState<PipelineStep[]>([])
  const [card, setCard] = useState<AnswerResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const lastQuestion = useRef<string | null>(null)

  const ask = useCallback((question: string) => {
    lastQuestion.current = question
    setStatus('streaming')
    setSteps([])
    setCard(null)
    setError(null)

    void (async () => {
      let res: Response
      try {
        res = await fetch('/api/answer/stream', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ question }),
        })
      } catch {
        setError(UNREACHABLE)
        setStatus('error')
        return
      }

      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as {
          error?: string
        } | null
        setError(body?.error ?? `Request failed (${res.status})`)
        setStatus('error')
        return
      }

      const reader = res.body.getReader()
      const textDecoder = new TextDecoder()
      const decode = createSseDecoder()
      let terminal: 'done' | 'error' | null = null

      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        for (const frame of decode(
          textDecoder.decode(value, { stream: true }),
        )) {
          let event: StreamEvent
          try {
            event = JSON.parse(frame.data) as StreamEvent
          } catch {
            continue // malformed frame — skip
          }
          if (PIPELINE_TYPES.has(event.type)) {
            setSteps((prev) => [...prev, event as PipelineStep])
          } else if (event.type === 'card') {
            setCard(event.result)
          } else if (event.type === 'done') {
            terminal = 'done'
          } else if (event.type === 'error') {
            terminal = 'error'
            setError(event.message)
          }
          // unknown event types fall through — ignored (forward compatibility)
        }
      }

      if (terminal === 'done') setStatus('done')
      else if (terminal === 'error') setStatus('error')
      else {
        setError(TRUNCATED)
        setStatus('error')
      }
    })()
  }, [])

  return { ask, status, steps, card, error, lastQuestion: lastQuestion.current }
}

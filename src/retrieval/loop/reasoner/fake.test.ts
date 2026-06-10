import { describe, expect, it } from 'vitest'
import { FakeLoopReasoner } from './fake'

describe('FakeLoopReasoner', () => {
  it('alwaysSufficient (default): plan echoes the query, assess is immediately sufficient', async () => {
    const r = new FakeLoopReasoner()
    expect(await r.plan('a question')).toEqual({ queries: ['a question'] })
    expect(await r.assess('a question', [])).toEqual({
      sufficient: true,
      followups: [],
    })
  })

  it('decompose: plan splits on " and " into sub-queries', async () => {
    const r = new FakeLoopReasoner({ mode: 'decompose' })
    expect(await r.plan('duty to acknowledge and duty to settle')).toEqual({
      queries: ['duty to acknowledge', 'duty to settle'],
    })
  })

  it('decompose: a query without " and " stays a single query', async () => {
    const r = new FakeLoopReasoner({ mode: 'decompose' })
    expect(await r.plan('single duty')).toEqual({ queries: ['single duty'] })
  })

  it('needsFollowup: insufficient once (one follow-up), then sufficient', async () => {
    const r = new FakeLoopReasoner({ mode: 'needsFollowup' })
    expect(await r.assess('q', [])).toEqual({
      sufficient: false,
      followups: ['follow-up query'],
    })
    expect(await r.assess('q', [])).toEqual({ sufficient: true, followups: [] })
  })
})

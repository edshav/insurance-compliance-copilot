import type { Reranker, RerankResult } from './types'

type RankItem = { id: number; score: number }
export type WorkersAiRerankResponse = {
  result?: { response: RankItem[] }
  response?: RankItem[]
}

export type WorkersAiRerankConfig = {
  accountId: string
  apiToken: string
  model?: string
}

/** Tolerates both the wrapped (result.response) and bare (response) shapes. */
export function parseRerank(json: WorkersAiRerankResponse): RerankResult[] {
  const response = json.result?.response ?? json.response
  if (!response) throw new Error('Workers AI rerank response had no results')
  return response.map((r) => ({ index: r.id, score: r.score }))
}

export class WorkersAiReranker implements Reranker {
  readonly id: string
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiRerankConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/baai/bge-reranker-base'
    this.id = this.model
  }

  async rerank(
    query: string,
    documents: string[],
    topN?: number,
  ): Promise<RerankResult[]> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const body: {
      query: string
      contexts: { text: string }[]
      top_k?: number
    } = {
      query,
      contexts: documents.map((text) => ({ text })),
    }
    if (topN !== undefined) body.top_k = topN
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI rerank failed: ${res.status} ${await res.text()}`,
      )
    }
    return parseRerank((await res.json()) as WorkersAiRerankResponse)
  }
}

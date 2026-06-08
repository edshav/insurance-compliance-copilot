import type { Embedder, EmbedMode } from './types'

type Embedding = number[] | { embedding: number[] }
export type WorkersAiResponse = {
  result?: { data: Embedding[] }
  data?: Embedding[]
}

export type WorkersAiConfig = {
  accountId: string
  apiToken: string
  model?: string
  dim?: number
}

/** Tolerates both documented Cloudflare response shapes. */
export function parseEmbeddings(json: WorkersAiResponse): number[][] {
  const data = json.result?.data ?? json.data
  if (!data) throw new Error('Workers AI response had no embeddings')
  return data.map((item) => (Array.isArray(item) ? item : item.embedding))
}

export class WorkersAiEmbedder implements Embedder {
  readonly id: string
  readonly dim: number
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string

  constructor(cfg: WorkersAiConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/baai/bge-m3'
    this.id = this.model
    this.dim = cfg.dim ?? 1024
  }

  async embed(texts: string[], _mode: EmbedMode): Promise<number[][]> {
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.accountId}/ai/run/${this.model}`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ text: texts }),
    })
    if (!res.ok) {
      throw new Error(
        `Workers AI embed failed: ${res.status} ${await res.text()}`,
      )
    }
    return parseEmbeddings((await res.json()) as WorkersAiResponse)
  }
}

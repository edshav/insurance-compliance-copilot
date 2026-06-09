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
  /** Max estimated tokens per request. Hard API cap is 60_000; 40_000 (est) ≈ ~38_000 real here, leaving headroom. */
  maxBatchTokens?: number
  /** Max inputs per request (defensive secondary cap). */
  maxBatchSize?: number
}

/** Tolerates both documented Cloudflare response shapes. */
export function parseEmbeddings(json: WorkersAiResponse): number[][] {
  const data = json.result?.data ?? json.data
  if (!data) throw new Error('Workers AI response had no embeddings')
  return data.map((item) => (Array.isArray(item) ? item : item.embedding))
}

// No in-process tokenizer, so estimate from char length. The usual ~4-chars/token
// prose rule is badly wrong here: this citation-heavy statutory corpus measured at
// ~1.14 tokens/char against bge-m3 (digits, §, and parentheses tokenize near
// per-character). 1.2 sits just above that, biased to OVER-count so batches stay
// safely under the 60_000-token request cap rather than overflow it.
const estimateTokens = (s: string): number => Math.ceil(s.length * 1.2)

/**
 * Greedily pack texts into batches under both a token budget and an input-count
 * cap, preserving input order. A single text larger than the budget gets its own
 * batch rather than being dropped — order and completeness are guaranteed.
 */
export function planBatches(
  texts: string[],
  maxTokens: number,
  maxSize: number,
  estimate: (s: string) => number = estimateTokens,
): string[][] {
  const batches: string[][] = []
  let current: string[] = []
  let tokens = 0
  for (const text of texts) {
    const tt = estimate(text)
    if (
      current.length > 0 &&
      (tokens + tt > maxTokens || current.length >= maxSize)
    ) {
      batches.push(current)
      current = []
      tokens = 0
    }
    current.push(text)
    tokens += tt
  }
  if (current.length > 0) batches.push(current)
  return batches
}

export class WorkersAiEmbedder implements Embedder {
  readonly id: string
  readonly dim: number
  private readonly accountId: string
  private readonly apiToken: string
  private readonly model: string
  private readonly maxBatchTokens: number
  private readonly maxBatchSize: number

  constructor(cfg: WorkersAiConfig) {
    this.accountId = cfg.accountId
    this.apiToken = cfg.apiToken
    this.model = cfg.model ?? '@cf/baai/bge-m3'
    this.id = this.model
    this.dim = cfg.dim ?? 1024
    this.maxBatchTokens = cfg.maxBatchTokens ?? 40_000
    this.maxBatchSize = cfg.maxBatchSize ?? 100
  }

  // bge-m3 caps a single /ai/run request at 60_000 tokens, so a whole-corpus
  // batch overflows. Split under the budget and concatenate in input order.
  async embed(texts: string[], _mode: EmbedMode): Promise<number[][]> {
    const out: number[][] = []
    for (const batch of planBatches(
      texts,
      this.maxBatchTokens,
      this.maxBatchSize,
    )) {
      out.push(...(await this.embedBatch(batch)))
    }
    return out
  }

  private async embedBatch(texts: string[]): Promise<number[][]> {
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

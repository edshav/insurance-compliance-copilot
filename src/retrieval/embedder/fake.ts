import type { Embedder, EmbedMode } from './types'

// FNV-1a → 32-bit seed.
function seedFrom(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0 || 1
}

/**
 * Deterministic, credential-free embedder for CI/tests. NOT semantic — it
 * tests pipeline mechanics (upsert, FTS, KNN ordering), never quality.
 * Mode is ignored so a query vector exactly matches the document vector of
 * the same text.
 */
export class FakeEmbedder implements Embedder {
  readonly id = 'fake'
  readonly dim: number

  constructor(dim = 1024) {
    this.dim = dim
  }

  async embed(texts: string[], _mode: EmbedMode): Promise<number[][]> {
    return texts.map((text) => {
      let s = seedFrom(text)
      const v = Array.from<number>({ length: this.dim })
      for (let i = 0; i < this.dim; i++) {
        // LCG (Numerical Recipes) → deterministic pseudo-random in [-1, 1).
        s = (Math.imul(s, 1664525) + 1013904223) >>> 0
        v[i] = (s / 0x100000000) * 2 - 1
      }
      const norm = Math.hypot(...v) || 1
      return v.map((x) => x / norm)
    })
  }
}

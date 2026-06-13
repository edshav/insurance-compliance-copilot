// src/evals/promptfoo/provider.ts
// Replay provider — returns the committed pipeline output for a test's item,
// keyed by context.vars.id (NOT question text). Deterministic, no LLM, no
// secrets. The gate replays; the live pipeline runs in eval:delta.
import type { ApiProvider, ProviderResponse } from 'promptfoo'
import { loadGoldenOutputs } from '../load'
import type { GoldenOutput } from '../schema'

export default class ReplayProvider implements ApiProvider {
  private byId: Map<string, GoldenOutput>

  constructor() {
    this.byId = new Map(loadGoldenOutputs().map((o) => [o.id, o]))
  }

  id() {
    return 'replay'
  }

  async callApi(
    _prompt: string,
    context?: { vars?: Record<string, unknown> },
  ): Promise<ProviderResponse> {
    const id = String(context?.vars?.id ?? '')
    const out = this.byId.get(id)
    if (!out) return { error: `no captured output for id "${id}"` }
    // Output is the human-readable answer text (or refusal) for the report. The
    // assertion does NOT depend on this — it re-loads the structured answer by
    // id from the same capture (see assert-entry.ts), so there is no reliance on
    // how Promptfoo surfaces provider metadata.
    const text =
      out.answer.kind === 'answered'
        ? out.answer.text
        : `REFUSED [${out.answer.reason}]`
    return { output: text }
  }
}

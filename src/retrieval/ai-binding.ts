/** Minimal structural view of the Workers AI binding (`env.AI`). Deliberately
 *  NOT the generated `Ai` type: its `run()` is generic over the model-catalog
 *  keys, which would couple this domain to worker-configuration.d.ts and force
 *  tests to construct catalog-typed mocks. The route casts `env.AI` to this
 *  seam; the runtime `.run` is the same function either way. */
export type AiRunner = {
  run(
    model: string,
    inputs: Record<string, unknown>,
    options?: { gateway?: AiGatewayOptions },
  ): Promise<unknown>
}

/** Deliberately minimal — only the gateway `id` is used today (D29). The real
 *  `env.AI.run` gateway type also accepts skipCache/cacheTtl/metadata; widening
 *  this when a call site needs one is a one-line change. */
export type AiGatewayOptions = { id: string }

/** Decorator that routes every `run()` through the named Cloudflare AI Gateway
 *  (D29). Applied once in `#/server` adapters when `AI_GATEWAY_ID` is set; when
 *  unset the binding is called directly (no-op). Merges rather than overwrites,
 *  so a future caller's own options and `gateway` sub-fields survive — the
 *  forced `id` is applied last, so the gateway target is always guaranteed. */
export function withGateway(ai: AiRunner, gatewayId: string): AiRunner {
  return {
    run: (model, inputs, options) =>
      ai.run(model, inputs, {
        ...options,
        gateway: { ...options?.gateway, id: gatewayId },
      }),
  }
}

/** Minimal structural view of the Workers AI binding (`env.AI`). Deliberately
 *  NOT the generated `Ai` type: its `run()` is generic over the model-catalog
 *  keys, which would couple this domain to worker-configuration.d.ts and force
 *  tests to construct catalog-typed mocks. The route casts `env.AI` to this
 *  seam; the runtime `.run` is the same function either way. */
export type AiRunner = {
  run(model: string, inputs: Record<string, unknown>): Promise<unknown>
}

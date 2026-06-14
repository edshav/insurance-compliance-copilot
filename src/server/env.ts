import type { AiRunner } from '#/retrieval'

/** What the services need from the Worker env — the AiRunner, the DB connection
 *  string, whether to run on the offline fake adapters, and the optional AI
 *  Gateway id to route the binding through (D29). `ai` is consumed only when
 *  `fake` is false; `gatewayId` only when both `fake` is false and it is set. */
export type ServiceEnv = {
  ai: AiRunner
  connectionString: string
  fake: boolean
  gatewayId?: string
}

/** Minimal structural view of the Worker env (avoids depending on the ambient
 *  generated `Env`; the real `env` satisfies it). */
export type WorkerEnv = {
  AI: unknown
  HYPERDRIVE: { connectionString: string }
  FAKE_AI: string
  AI_GATEWAY_ID: string
}

/** Fold the per-route env casts (the generated Ai type → the structural AiRunner;
 *  the "" FAKE_AI literal → string) into one place. An empty AI_GATEWAY_ID means
 *  "no gateway" — the binding is called directly (no-op routing). */
export function serviceEnv(env: WorkerEnv): ServiceEnv {
  return {
    ai: env.AI as AiRunner,
    connectionString: env.HYPERDRIVE.connectionString,
    fake: env.FAKE_AI === '1',
    gatewayId: env.AI_GATEWAY_ID || undefined,
  }
}

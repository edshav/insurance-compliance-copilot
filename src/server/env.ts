import type { AiRunner } from '#/retrieval'

/** What the services need from the Worker env — the AiRunner, the DB connection
 *  string, and whether to run on the offline fake adapters. `ai` is consumed only
 *  when `fake` is false. */
export type ServiceEnv = {
  ai: AiRunner
  connectionString: string
  fake: boolean
}

/** Minimal structural view of the Worker env (avoids depending on the ambient
 *  generated `Env`; the real `env` satisfies it). */
export type WorkerEnv = {
  AI: unknown
  HYPERDRIVE: { connectionString: string }
  FAKE_AI: string
}

/** Fold the per-route env casts (the generated Ai type → the structural AiRunner;
 *  the "" FAKE_AI literal → string) into one place. */
export function serviceEnv(env: WorkerEnv): ServiceEnv {
  return {
    ai: env.AI as AiRunner,
    connectionString: env.HYPERDRIVE.connectionString,
    fake: env.FAKE_AI === '1',
  }
}

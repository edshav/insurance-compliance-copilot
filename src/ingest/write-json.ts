import { writeFileSync } from 'node:fs'
import { format, resolveConfig } from 'prettier'

/**
 * Write a value as Prettier-formatted JSON.
 *
 * Generated corpus artifacts are committed and must pass `prettier --check`
 * (part of `pnpm check`). `JSON.stringify(value, null, 2)` is NOT Prettier-
 * stable: it puts every array element on its own line, while Prettier collapses
 * short arrays (e.g. `["a", "1"]`) onto one. Routing every write through
 * Prettier — using the project config, same as the check — keeps generation and
 * validation a fixed point: regenerate, then `prettier --check` is a no-op.
 *
 * Formatting is purely cosmetic for these files: `validateChunks` /
 * `validateCorpus` compare parsed content, so they are indifferent to it.
 */
export async function writeJson(
  filePath: string,
  value: unknown,
): Promise<void> {
  const options = await resolveConfig(filePath)
  const json = await format(JSON.stringify(value), {
    ...options,
    filepath: filePath,
  })
  writeFileSync(filePath, json)
}

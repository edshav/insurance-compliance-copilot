import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { format } from 'oxfmt'
import type { FormatConfig } from 'oxfmt'

// Single source of truth: format generated JSON with the SAME `.oxfmtrc.json`
// the `oxfmt --check` gate uses, resolved relative to this file (not cwd) so it
// holds wherever a generator runs from. Strip the config-file-only keys that the
// `format()` API's FormatConfig doesn't accept ($schema, ignorePatterns).
const rc = JSON.parse(
  readFileSync(
    fileURLToPath(new URL('../../.oxfmtrc.json', import.meta.url)),
    'utf8',
  ),
) as Record<string, unknown>
delete rc.$schema
delete rc.ignorePatterns
const formatOptions = rc as FormatConfig

/**
 * Write a value as Oxfmt-formatted JSON.
 *
 * Generated corpus artifacts are committed and must pass `oxfmt --check`
 * (part of `pnpm check`). The input is *compact* `JSON.stringify(value)` on
 * purpose: Oxfmt's default `objectWrap: "preserve"` keeps an object/array on
 * whatever line shape it arrives in, so feeding it the one-line form lets Oxfmt
 * re-wrap purely by `printWidth` — short arrays collapse (e.g. `["a", "1"]`),
 * long ones wrap. Routing every write through Oxfmt with the project config
 * keeps generation and validation a fixed point: regenerate, then `oxfmt
 * --check` is a no-op.
 *
 * Formatting is purely cosmetic for these files: `validateChunks` /
 * `validateCorpus` compare parsed content, so they are indifferent to it.
 */
export async function writeJson(
  filePath: string,
  value: unknown,
): Promise<void> {
  const { code, errors } = await format(
    filePath,
    JSON.stringify(value),
    formatOptions,
  )
  if (errors.length > 0) {
    throw new Error(
      `oxfmt failed to format ${filePath}: ${errors.map((e) => e.message).join('; ')}`,
    )
  }
  writeFileSync(filePath, code)
}

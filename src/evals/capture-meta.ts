// src/evals/capture-meta.ts
// Staleness fingerprints for the frozen capture. goldenHash covers the golden +
// no-answer data; pipelineHash covers src/retrieval/**/*.ts (excl. tests) — the
// EXACT call graph eval:delta runs to produce the capture (src/server is NOT in
// it, so it is excluded). scorer-version is deliberately NOT hashed: scorers run
// live at gate time. See spec §7.
import { createHash } from 'node:crypto'
import { execSync } from 'node:child_process'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type GateCaptureMeta = {
  goldenHash: string
  pipelineHash: string
  capturedAtSha: string
  capturedAt: string
}

export const captureMetaPath = () =>
  join(process.cwd(), 'evals', 'golden', 'capture-meta.json')

/** Recursively list .ts files under a dir (paths RELATIVE to dir, for a
 *  location-independent hash key), sorted, excluding *.test.ts. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
}

/** sha256 over the sorted (relativePath, content) pairs — the relative path is
 *  the stable hash key (NOT the absolute path, which would bake the checkout
 *  location into the digest and false-positive the staleness gate across
 *  CI/local). Content is read via the absolute path. */
function hashFiles(dir: string, files: string[]): string {
  const h = createHash('sha256')
  for (const f of files) {
    h.update(f)
    h.update('\0')
    h.update(readFileSync(join(dir, f)))
    h.update('\0')
  }
  return h.digest('hex')
}

export function goldenHash(): string {
  const dir = join(process.cwd(), 'evals', 'golden')
  return hashFiles(dir, ['golden.json', 'no-answer.json'])
}

export function pipelineHash(): string {
  const dir = join(process.cwd(), 'src', 'retrieval')
  return hashFiles(dir, sourceFiles(dir))
}

export function readCaptureMeta(path = captureMetaPath()): GateCaptureMeta {
  return JSON.parse(readFileSync(path, 'utf8')) as GateCaptureMeta
}

/** Stamp the capture meta. `new Date()`/git are fine here — this is a Node CLI,
 *  not a replay-sensitive workflow script. */
export function writeCaptureMeta(path = captureMetaPath()): GateCaptureMeta {
  const sha = execSync('git rev-parse --short HEAD').toString().trim()
  const meta: GateCaptureMeta = {
    goldenHash: goldenHash(),
    pipelineHash: pipelineHash(),
    capturedAtSha: sha,
    capturedAt: new Date().toISOString(),
  }
  writeFileSync(path, JSON.stringify(meta, null, 2) + '\n')
  return meta
}

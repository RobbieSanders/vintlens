// Bundles and runs plugins/vivint/test/vivint.test.ts using Node's built-in test runner.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
let esbuild
try {
  esbuild = createRequire(join(root, 'package.json'))('esbuild')
} catch {
  esbuild = createRequire(resolve(root, '..', '..', 'desktop', 'package.json'))('esbuild')
}
const stage = mkdtempSync(join(tmpdir(), 'vivint-plugin-test-'))
const outFile = join(stage, 'vivint.test.cjs')

try {
  await esbuild.build({
    entryPoints: [join(root, 'test', 'vivint.test.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: outFile
  })
  const res = spawnSync(process.execPath, ['--test', outFile], { stdio: 'inherit' })
  process.exitCode = res.status ?? 1
} finally {
  rmSync(stage, { recursive: true, force: true })
}

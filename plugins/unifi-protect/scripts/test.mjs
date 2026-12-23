// Runs plugins/unifi-protect unit tests by compiling test/unifi.test.ts with esbuild and running node --test.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
let esbuild
try {
  esbuild = createRequire(join(root, 'package.json'))('esbuild')
} catch {
  esbuild = createRequire(resolve(root, '..', '..', 'desktop', 'package.json'))('esbuild')
}
const tempDir = mkdtempSync(join(tmpdir(), 'unifi-plugin-test-'))
const outFile = join(tempDir, 'unifi.test.cjs')

try {
  await esbuild.build({
    entryPoints: [join(root, 'test', 'unifi.test.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile: outFile
  })
  execFileSync(process.execPath, ['--test', outFile], { stdio: 'inherit' })
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}

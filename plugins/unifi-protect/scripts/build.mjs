// Bundles plugins/unifi-protect/ into a self-contained plugins/unifi-protect/dist/ package
// (manifest.json + index.cjs) with zero external runtime dependencies.
import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const outDir = join(root, 'dist')
mkdirSync(outDir, { recursive: true })

let esbuild
try {
  esbuild = createRequire(join(root, 'package.json'))('esbuild')
} catch {
  esbuild = createRequire(resolve(root, '..', '..', 'desktop', 'package.json'))('esbuild')
}

await esbuild.build({
  entryPoints: [join(root, 'src', 'index.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: join(outDir, 'index.cjs')
})

copyFileSync(join(root, 'manifest.json'), join(outDir, 'manifest.json'))
console.log(`Built standalone UniFi Protect plugin into ${outDir}`)

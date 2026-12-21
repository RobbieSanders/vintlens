// Bundles plugins/vivint/ into a self-contained plugins/vivint/dist/ package (manifest.json + index.cjs)
// with zero external runtime dependencies so users can import it directly into ArgusView.
import { copyFileSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const outDir = join(root, 'dist')
mkdirSync(outDir, { recursive: true })

// Resolve esbuild from either plugins/vivint/node_modules or ../../desktop/node_modules.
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
  nodePaths: [
    join(root, 'node_modules'),
    resolve(root, '..', '..', 'desktop', 'node_modules')
  ],
  outfile: join(outDir, 'index.cjs')
})

copyFileSync(join(root, 'manifest.json'), join(outDir, 'manifest.json'))
copyFileSync(join(root, 'LICENSE-VIVINTPY.txt'), join(outDir, 'LICENSE-VIVINTPY.txt'))
console.log(`Built standalone Vivint plugin into ${outDir}`)

// Bundles the standalone external Vivint connector plugin package into dist/plugins/vivint-plugin/
// with manifest.json + index.cjs so it can be loaded or distributed independently of the core app.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const outDir = join(root, 'dist', 'plugins', 'vivint-plugin')
mkdirSync(outDir, { recursive: true })

await build({
  entryPoints: [join(root, 'src', 'main', 'plugins', 'vivintPluginEntry.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile: join(outDir, 'index.cjs'),
  external: ['@grpc/grpc-js']
})

const manifest = {
  id: 'vivint',
  name: 'Vivint',
  version: '1.0.0',
  apiVersion: 1,
  entry: 'index.cjs',
  description: 'Independent, unofficial Vivint camera connector plugin (local RTSP + 2FA).',
  author: '@1TickRob',
  capabilities: ['rtsp', 'history', 'pushEvents']
}
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
console.log(`Packed standalone Vivint plugin into ${outDir}`)

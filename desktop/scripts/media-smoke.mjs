// Builds and runs the end-to-end media smoke test: `npm run smoke:media`.
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { builtinModules } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { build } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// Development-only RTSP server (MediaMTX, MIT) used as the synthetic camera; never shipped.
const tools = join(root, 'out', 'tools')
const mediamtx = join(tools, 'mediamtx.exe')
if (!existsSync(mediamtx)) {
  mkdirSync(tools, { recursive: true })
  const release = await (await fetch('https://api.github.com/repos/bluenviron/mediamtx/releases/latest', { headers: { 'User-Agent': 'vintlens-smoke' } })).json()
  const asset = release.assets.find(a => /windows_amd64\.zip$/.test(a.name))
  if (!asset) throw new Error('MediaMTX Windows build not found')
  const zip = join(tools, asset.name)
  writeFileSync(zip, Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer()))
  execFileSync('tar', ['-xf', zip, '-C', tools])
  console.log(`[smoke] downloaded ${asset.name}`)
}
// The synthetic camera requires credentials (like a Vivint camera) to exercise the auth relay.
const auth = process.env.SMOKE_AUTH === 'basic' ? 'basic' : 'digest'
const config = join(tools, `smoke-${auth}.yml`)
writeFileSync(config, [
  `rtspAuthMethods: [${auth}]`, 'hls: no', 'webrtc: no', 'srt: no', 'rtmp: no', 'api: no',
  'authInternalUsers:',
  '  - user: any', "    ips: ['127.0.0.1', '::1']", '    permissions:', '      - action: publish',
  '  - user: viewer', "    pass: 'p@ss;w0rd&x'", '    permissions:', '      - action: read',
  'paths:', '  all_others:', ''
].join('\n'))
console.log(`[smoke] camera authentication: ${auth}`)
const server = spawn(mediamtx, [config], { cwd: tools, stdio: 'ignore' })
// Built inside the project so the bundle resolves node_modules (ffmpeg-static).
mkdirSync(join(root, 'out'), { recursive: true })
const out = mkdtempSync(join(root, 'out', 'smoke-'))
await build({
  configFile: false, logLevel: 'warn', root: join(root, 'test/smoke'), base: './',
  build: { outDir: join(out, 'page'), emptyOutDir: true }
})
await build({
  configFile: false, logLevel: 'warn', root,
  build: {
    ssr: join(root, 'test/smoke/main.ts'), outDir: join(out, 'main'), emptyOutDir: true,
    rollupOptions: { external: ['electron', 'ffmpeg-static', ...builtinModules, ...builtinModules.map(m => `node:${m}`)], output: { format: 'cjs', entryFileNames: 'main.cjs' } }
  }
})
const child = spawn(electron, [join(out, 'main', 'main.cjs')], {
  cwd: root, stdio: 'inherit', env: { ...process.env, SMOKE_OUT: out, SMOKE_PAGE: join(out, 'page', 'index.html') }
})
child.on('exit', code => { server.kill(); console.log(`[smoke] artifacts in ${out}`); process.exit(code ?? 1) })

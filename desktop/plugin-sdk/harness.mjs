#!/usr/bin/env node
// ArgusView Plugin SDK — Mock Test Harness (zero dependencies).
// Usage: node plugin-sdk/harness.mjs <path-to-plugin-folder>
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const RESERVED = new Set(['rtsp', 'onvif', 'bridge'])

export async function verifyPlugin(pluginDir, options = {}) {
  const root = resolve(pluginDir)
  const manifestPath = join(root, 'manifest.json')
  if (!existsSync(manifestPath)) throw new Error('manifest.json not found in ' + root)

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (typeof manifest.id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,40}$/.test(manifest.id)) {
    throw new Error('Invalid manifest.id: must match /^[a-z0-9][a-z0-9-]{1,40}$/')
  }
  if (RESERVED.has(manifest.id)) throw new Error(`Reserved plugin id: ${manifest.id}`)
  if (manifest.apiVersion !== 1) throw new Error(`Unsupported apiVersion: ${manifest.apiVersion} (expected 1)`)
  if (typeof manifest.entry !== 'string' || !/\.(c|m)?js$/i.test(manifest.entry)) {
    throw new Error('manifest.entry must be a relative .js/.cjs/.mjs file')
  }
  const entryPath = resolve(root, manifest.entry)
  const rel = relative(root, entryPath)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || !existsSync(entryPath) || !statSync(entryPath).isFile()) {
    throw new Error(`Entry file not found inside plugin dir: ${manifest.entry}`)
  }

  let loaded
  if (entryPath.toLowerCase().endsWith('.mjs')) loaded = await import(pathToFileURL(entryPath).href)
  else loaded = createRequire(entryPath)(entryPath)
  const mod = loaded && typeof loaded === 'object' && 'default' in loaded ? loaded.default : loaded
  const plugin = typeof mod === 'function' ? await mod() : mod

  if (!plugin || typeof plugin.connect !== 'function' || typeof plugin.listCameras !== 'function') {
    throw new Error('Plugin entry must export connect() and listCameras().')
  }

  const schema = plugin.setupSchema ? await plugin.setupSchema() : []
  if (!Array.isArray(schema)) throw new Error('setupSchema() must return an array.')

  const secretsMap = { ...(options.initialSecrets ?? {}) }
  const secrets = {
    get: k => secretsMap[k],
    getAll: () => ({ ...secretsMap }),
    set: async (k, v) => { secretsMap[k] = v },
    setMany: async vals => { Object.assign(secretsMap, vals) },
    delete: async k => { delete secretsMap[k] },
    clear: async () => { for (const k of Object.keys(secretsMap)) delete secretsMap[k] }
  }

  let connectResult = null
  let cameras = null
  if (options.mockConfig) {
    connectResult = await plugin.connect('test-instance', options.mockConfig, secrets)
    if (connectResult?.status === 'mfa_required' && options.mockMfaCode && typeof plugin.verify === 'function') {
      connectResult = await plugin.verify('test-instance', options.mockMfaCode, secrets)
    }
    if (connectResult?.status === 'connected') {
      cameras = await plugin.listCameras('test-instance', secrets, 'Test Source')
      if (!Array.isArray(cameras)) throw new Error('listCameras() must return an array.')
    }
  }

  return {
    ok: true,
    manifest,
    schema,
    connectResult,
    cameras,
    secretsKeys: Object.keys(secretsMap)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))) {
  const target = process.argv[2]
  if (!target) {
    console.error('Usage: node plugin-sdk/harness.mjs <plugin-directory>')
    process.exit(1)
  }
  verifyPlugin(target)
    .then(res => {
      console.log(`✓ Plugin "${res.manifest.name}" (${res.manifest.id} v${res.manifest.version}) passed SDK verification.`)
      console.log(`  Setup fields (${res.schema.length}): ${res.schema.map(f => f.name).join(', ') || 'none'}`)
    })
    .catch(err => {
      console.error('✗ Plugin verification failed:', err.message)
      process.exit(1)
    })
}

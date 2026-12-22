// Phase 4 PluginManager: discovers, installs (folder, .zip, or HTTPS release URL),
// validates, runs (via isolated PluginHost processes), and uninstalls external camera plugins.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { inflateRawSync } from 'node:zlib'
import { SafeError } from '../core/errors'
import type { SourceVault } from '../vault'
import { PluginHost, type PluginHostOptions } from './host'
import { validateManifest, type PluginManifest } from './protocol'
import type { InstalledPluginInfo } from '../../shared/types'

export type { InstalledPluginInfo }

const MAX_ZIP_BYTES = 25 * 1024 * 1024
const MAX_EXTRACTED_BYTES = 60 * 1024 * 1024
const MAX_ZIP_ENTRIES = 500

/**
 * Safe zero-dependency ZIP extractor (STORE + DEFLATE) with Zip-Slip path traversal protection
 * and total size / file-count limits.
 */
export function extractZipSafely(zipBuffer: Buffer, destDir: string): void {
  // Find End of Central Directory record (signature 0x06054b50) scanning backwards from end.
  let eocd = -1
  const minPos = Math.max(0, zipBuffer.length - 65557)
  for (let i = zipBuffer.length - 22; i >= minPos; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new SafeError('File is not a valid .zip plugin archive.')

  const totalEntries = zipBuffer.readUInt16LE(eocd + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocd + 16)
  if (totalEntries > MAX_ZIP_ENTRIES) throw new SafeError('Plugin archive contains too many files.')

  const root = resolve(destDir)
  mkdirSync(root, { recursive: true })
  let offset = cdOffset
  let extractedTotal = 0

  for (let idx = 0; idx < totalEntries; idx++) {
    if (offset + 46 > zipBuffer.length || zipBuffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new SafeError('Corrupted .zip plugin archive.')
    }
    const method = zipBuffer.readUInt16LE(offset + 10)
    const compressedSize = zipBuffer.readUInt32LE(offset + 20)
    const uncompressedSize = zipBuffer.readUInt32LE(offset + 24)
    const nameLen = zipBuffer.readUInt16LE(offset + 28)
    const extraLen = zipBuffer.readUInt16LE(offset + 30)
    const commentLen = zipBuffer.readUInt16LE(offset + 32)
    const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42)
    const rawName = zipBuffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8').replace(/\\/g, '/')
    offset += 46 + nameLen + extraLen + commentLen

    if (!rawName || rawName.startsWith('/') || rawName.includes('\0')) {
      throw new SafeError('Plugin archive contains an unsafe file path.')
    }
    const target = resolve(root, rawName)
    const rel = relative(root, target)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw new SafeError('Plugin archive contains a path traversal entry.')
    }
    if (rawName.endsWith('/')) {
      mkdirSync(target, { recursive: true })
      continue
    }

    extractedTotal += uncompressedSize
    if (extractedTotal > MAX_EXTRACTED_BYTES) throw new SafeError('Plugin archive exceeds maximum allowed size.')

    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new SafeError('Corrupted local entry in .zip archive.')
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize)

    let data: Buffer
    if (method === 0) data = compressed
    else if (method === 8) data = inflateRawSync(compressed)
    else throw new SafeError(`Unsupported .zip compression method (${method}).`)

    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, data)
  }
}

/** Finds the folder containing manifest.json (either dir itself or a single top-level subfolder). */
function locatePluginRoot(dir: string): string {
  if (existsSync(join(dir, 'manifest.json'))) return dir
  const entries = readdirSync(dir).filter(name => !name.startsWith('.') && name !== '__MACOSX')
  if (entries.length === 1) {
    const nested = join(dir, entries[0])
    if (statSync(nested).isDirectory() && existsSync(join(nested, 'manifest.json'))) return nested
  }
  throw new SafeError('No manifest.json found in plugin package.')
}

export interface PluginManagerHooks {
  onPluginLoaded(host: PluginHost): void
  onPluginUnloaded(pluginId: string): void
}

export class PluginManager {
  private readonly hosts = new Map<string, PluginHost>()

  constructor(
    readonly pluginsDir: string,
    private readonly sourceVault: SourceVault,
    private readonly hooks: PluginManagerHooks,
    private readonly hostOptions: PluginHostOptions = {}
  ) {}

  get(pluginId: string): PluginHost | undefined {
    return this.hosts.get(pluginId)
  }

  list(): InstalledPluginInfo[] {
    return [...this.hosts.values()].map(h => this.info(h))
  }

  private info(host: PluginHost): InstalledPluginInfo {
    const m = host.manifest
    return {
      id: m.id,
      name: m.name,
      version: m.version,
      ...(m.description ? { description: m.description } : {}),
      ...(m.author ? { author: m.author } : {}),
      ...(m.homepage ? { homepage: m.homepage } : {}),
      capabilities: [...m.capabilities],
      setupSchema: host.setupSchema(),
      status: host.status,
      ...(host.error ? { error: host.error } : {})
    }
  }

  /** Scans `<userData>/plugins/` and starts every valid installed plugin in an isolated worker. */
  async loadInstalled(): Promise<InstalledPluginInfo[]> {
    if (!existsSync(this.pluginsDir)) return []
    const entries = readdirSync(this.pluginsDir)
    for (const name of entries) {
      const dir = join(this.pluginsDir, name)
      try {
        if (!statSync(dir).isDirectory()) continue
        const manifestPath = join(dir, 'manifest.json')
        if (!existsSync(manifestPath)) continue
        const manifest = validateManifest(JSON.parse(readFileSync(manifestPath, 'utf8')), dir)
        await this.mount(manifest, dir)
      } catch {
        // One broken plugin folder must never prevent the app or other plugins from loading.
      }
    }
    return this.list()
  }

  private async mount(manifest: PluginManifest, dir: string): Promise<InstalledPluginInfo> {
    const prev = this.hosts.get(manifest.id)
    if (prev) {
      prev.dispose()
      this.hosts.delete(manifest.id)
      this.hooks.onPluginUnloaded(manifest.id)
    }
    const host = new PluginHost(manifest, dir, this.sourceVault, this.hostOptions)
    try {
      await host.start()
    } catch {
      // Keep host registered in 'crashed' state so Settings can show the error & allow uninstall.
    }
    this.hosts.set(manifest.id, host)
    this.hooks.onPluginLoaded(host)
    return this.info(host)
  }

  /** Installs (or updates) a plugin from an unpacked local directory. */
  async installFromFolder(folderPath: string): Promise<InstalledPluginInfo> {
    if (!existsSync(folderPath) || !statSync(folderPath).isDirectory()) {
      throw new SafeError('Selected plugin folder does not exist.')
    }
    const root = locatePluginRoot(folderPath)
    let rawManifest: unknown
    try {
      rawManifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'))
    } catch {
      throw new SafeError('Plugin manifest.json is not valid JSON.')
    }
    const manifest = validateManifest(rawManifest, root)

    mkdirSync(this.pluginsDir, { recursive: true })
    const dest = join(this.pluginsDir, manifest.id)
    const prev = this.hosts.get(manifest.id)
    if (prev) {
      prev.dispose()
      this.hosts.delete(manifest.id)
      this.hooks.onPluginUnloaded(manifest.id)
    }
    if (resolve(root) !== resolve(dest)) {
      rmSync(dest, { recursive: true, force: true })
      cpSync(root, dest, { recursive: true })
    }
    const installed = await this.mount(manifest, dest)
    if (installed.status === 'crashed') {
      throw new SafeError(installed.error || `Plugin "${manifest.name}" failed to initialize.`)
    }
    return installed
  }

  /** Installs (or updates) a plugin from a local `.zip` archive. */
  async installFromZip(zipPath: string): Promise<InstalledPluginInfo> {
    if (!existsSync(zipPath) || !statSync(zipPath).isFile()) {
      throw new SafeError('Selected plugin .zip file does not exist.')
    }
    const stat = statSync(zipPath)
    if (stat.size <= 0 || stat.size > MAX_ZIP_BYTES) {
      throw new SafeError('Plugin .zip file is empty or exceeds the 25 MB limit.')
    }
    const stage = mkdtempSync(join(tmpdir(), 'argusview-plugin-zip-'))
    try {
      extractZipSafely(readFileSync(zipPath), stage)
      return await this.installFromFolder(stage)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }

  /** Downloads a plugin `.zip` from an HTTPS release URL (e.g. GitHub Releases) and installs it. */
  async installFromUrl(rawUrl: string): Promise<InstalledPluginInfo> {
    const trimmed = rawUrl.trim()
    let parsed: URL
    try {
      parsed = new URL(trimmed)
    } catch {
      throw new SafeError('Enter a valid HTTPS plugin .zip URL.')
    }
    if (parsed.protocol !== 'https:') {
      throw new SafeError('Plugin download URL must use https://.')
    }
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(parsed.hostname)) {
      throw new SafeError('Plugin download URL must be a public HTTPS host.')
    }

    const stage = mkdtempSync(join(tmpdir(), 'argusview-plugin-url-'))
    try {
      const response = await fetch(parsed.toString(), {
        headers: { Accept: 'application/zip, application/octet-stream' },
        redirect: 'follow',
        signal: AbortSignal.timeout(30000)
      })
      if (!response.ok || !response.body) {
        throw new SafeError(`Could not download plugin (HTTP ${response.status}).`)
      }
      if (!response.url.startsWith('https://')) {
        throw new SafeError('Plugin download redirected to an insecure URL.')
      }
      const len = Number(response.headers.get('content-length') ?? '0')
      if (len > MAX_ZIP_BYTES) throw new SafeError('Plugin download exceeds the 25 MB limit.')

      const chunks: Uint8Array[] = []
      let total = 0
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        total += value.length
        if (total > MAX_ZIP_BYTES) {
          await reader.cancel()
          throw new SafeError('Plugin download exceeds the 25 MB limit.')
        }
        chunks.push(value)
      }
      const zipFile = join(stage, 'plugin.zip')
      writeFileSync(zipFile, Buffer.concat(chunks))
      return await this.installFromZip(zipFile)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }

  /** Stops and removes an installed plugin package along with any saved sources belonging to it. */
  async uninstall(pluginId: string): Promise<boolean> {
    const clean = pluginId.trim().toLowerCase()
    if (clean === 'rtsp' || clean === 'onvif' || clean === 'bridge') return false
    const host = this.hosts.get(clean)
    if (host) {
      host.dispose()
      this.hosts.delete(clean)
      this.hooks.onPluginUnloaded(clean)
    }
    const dir = join(this.pluginsDir, clean)
    const existed = !!host || existsSync(dir)
    if (existed) {
      for (const rec of this.sourceVault.byProvider(clean)) {
        await this.sourceVault.remove(rec.instanceId)
      }
      if (existsSync(dir)) rmSync(dir, { recursive: true, force: true })
    }
    return existed
  }

  disposeAll(): void {
    for (const host of this.hosts.values()) host.dispose()
    this.hosts.clear()
  }
}

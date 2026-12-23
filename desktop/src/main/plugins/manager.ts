// Phase 4 PluginManager: discovers, installs (folder, .zip, or HTTPS release URL),
// validates, runs (via isolated PluginHost processes), and uninstalls external camera plugins.
import { createHash } from 'node:crypto'
import { lookup as dnsLookupCallback } from 'node:dns'
import { lookup as dnsLookup } from 'node:dns/promises'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { request as httpsRequest } from 'node:https'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable } from 'node:stream'
import { inflateRawSync } from 'node:zlib'
import { SafeError } from '../core/errors'
import { Mutex } from '../core/mutex'
import type { SourceVault } from '../vault'
import { PluginHost, type PluginHostOptions } from './host'
import { PLUGIN_ID_RE, RESERVED_PLUGIN_IDS, validateManifest, type PluginManifest } from './protocol'
import type { InstalledPluginInfo } from '../../shared/types'

export type { InstalledPluginInfo }

const MAX_ZIP_BYTES = 25 * 1024 * 1024
const MAX_EXTRACTED_BYTES = 60 * 1024 * 1024
const MAX_ZIP_ENTRIES = 500
const PLUGIN_ARCHIVE_EXT = /\.(zip|avplugin)$/i

function parseIpv4(host: string): [number, number, number, number] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!m) return null
  const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] as [number, number, number, number]
  return octets.every(n => n >= 0 && n <= 255) ? octets : null
}

function isPrivateIpv4(a: number, b: number, c = 0): boolean {
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && c === 0) return true // IETF protocol assignments 192.0.0.0/24
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 169 && b === 254) return true
  if (a === 198 && (b === 18 || b === 19)) return true // Benchmarking 198.18.0.0/15
  if (a >= 224) return true // Multicast & reserved 224.0.0.0/4+
  return false
}

function parseIpv6(raw: string): number[] | null {
  const host = raw.split('%')[0]
  const halves = host.split('::')
  if (halves.length > 2) return null

  const parsePart = (part: string): number[] | null => {
    if (!part) return []
    const items = part.split(':')
    const out: number[] = []
    for (let i = 0; i < items.length; i++) {
      const seg = items[i]
      if (seg.includes('.')) {
        if (i !== items.length - 1) return null
        const v4 = parseIpv4(seg)
        if (!v4) return null
        out.push((v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3])
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(seg)) return null
        out.push(parseInt(seg, 16))
      }
    }
    return out
  }

  const left = parsePart(halves[0])
  if (!left) return null
  if (halves.length === 1) return left.length === 8 ? left : null
  const right = parsePart(halves[1])
  if (!right) return null
  const missing = 8 - (left.length + right.length)
  if (missing < 0) return null
  return [...left, ...new Array<number>(missing).fill(0), ...right]
}

/**
 * Returns true if the given URL hostname resolves syntactically to a loopback, link-local,
 * or private IPv4/IPv6 address (`localhost`, `127.*`, `10.*`, `192.168.*`, `172.16-31.*`,
 * `169.254.*`, `::1`, `fc00::/7`, `fe80::/10`, and IPv4-mapped IPv6 equivalents).
 */
export function isPrivateOrLoopbackHost(rawHostname: string): boolean {
  let host = rawHostname.trim().toLowerCase()
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1)
  host = host.replace(/\.+$/, '')
  if (!host) return true
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true

  const v4 = parseIpv4(host)
  if (v4) return isPrivateIpv4(v4[0], v4[1], v4[2])

  if (host.includes(':')) {
    const words = parseIpv6(host)
    if (!words) return true
    if (words.every(w => w === 0)) return true // ::
    if (words.slice(0, 7).every(w => w === 0) && words[7] === 1) return true // ::1
    if ((words[0] & 0xfe00) === 0xfc00) return true // fc00::/7 (ULA)
    if ((words[0] & 0xffc0) === 0xfe80) return true // fe80::/10 (link-local)
    if ((words[0] & 0xff00) === 0xff00) return true // ff00::/8 (multicast)
    // IPv4-mapped IPv6 (::ffff:a.b.c.d or ::ffff:xxxx:yyyy)
    if (words.slice(0, 5).every(w => w === 0) && words[5] === 0xffff) {
      return isPrivateIpv4(words[6] >> 8, words[6] & 0xff, words[7] >> 8)
    }
    // NAT64 well-known prefix (64:ff9b::/96) and local-use prefix (64:ff9b:1::/48)
    if (words[0] === 0x0064 && words[1] === 0xff9b && ((words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0) || words[2] === 0x0001)) {
      return true
    }
    // Deprecated IPv4-compatible IPv6 (::a.b.c.d)
    if (words.slice(0, 6).every(w => w === 0) && (words[6] !== 0 || words[7] > 1)) {
      return isPrivateIpv4(words[6] >> 8, words[6] & 0xff, words[7] >> 8)
    }
    return false
  }
  if (!host.includes('.')) return true // Single-label intranet hostnames
  return false
}

/** Validates that a plugin download URL is a public `https://` URL (port 443, no embedded creds). */
export function validatePublicHttpsUrl(rawUrl: string): URL {
  const trimmed = rawUrl.trim()
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SafeError('Enter a valid HTTPS plugin package URL.')
  }
  if (parsed.protocol !== 'https:') {
    throw new SafeError('Plugin download URL must use https://.')
  }
  if (parsed.username || parsed.password || (parsed.port && parsed.port !== '443')) {
    throw new SafeError('Plugin download URL must use standard HTTPS without credentials.')
  }
  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new SafeError('Plugin download URL must be a public HTTPS host.')
  }
  return parsed
}

/** Resolves a hostname via DNS and verifies every returned IP is public (blocks DNS rebinding / split-horizon private IPs). */
export async function validateResolvedPublicHost(rawHostname: string): Promise<void> {
  const host = rawHostname.trim().replace(/^\[|\]$/g, '')
  if (isPrivateOrLoopbackHost(host)) {
    throw new SafeError('Target host must be a public HTTPS address.')
  }
  if (parseIpv4(host) || host.includes(':')) return
  let records: Array<{ address: string }>
  try {
    records = await dnsLookup(host, { all: true, verbatim: true })
  } catch {
    throw new SafeError('Could not resolve download host.')
  }
  if (!records.length || records.some(r => isPrivateOrLoopbackHost(r.address))) {
    throw new SafeError('Target host resolved to a private or local network address.')
  }
}

const NATIVE_FETCH = globalThis.fetch

/**
 * DNS-pinning HTTPS request: validates every resolved IP inside the socket `lookup` hook
 * and connects directly to that validated IP (zero DNS-rebinding TOCTOU window).
 * Falls back to `globalThis.fetch` only when tests have explicitly replaced/spied on `globalThis.fetch`.
 */
export function pinnedHttpsFetch(
  target: URL,
  options: { headers?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<Response> {
  if (target.protocol !== 'https:' || target.username || target.password || (target.port && target.port !== '443') || isPrivateOrLoopbackHost(target.hostname)) {
    return Promise.reject(new SafeError('Target URL must be a public HTTPS host.'))
  }
  if (globalThis.fetch !== NATIVE_FETCH) {
    const signals = [AbortSignal.timeout(options.timeoutMs ?? 30000), ...(options.signal ? [options.signal] : [])]
    return globalThis.fetch(target.toString(), {
      headers: options.headers,
      redirect: 'manual',
      signal: signals.length > 1 ? AbortSignal.any(signals) : signals[0]
    })
  }
  return new Promise<Response>((resolveResponse, rejectResponse) => {
    if (options.signal?.aborted) { rejectResponse(new SafeError('Request canceled.')); return }
    let settled = false
    const done = (fn: () => void): void => { if (settled) return; settled = true; fn() }

    const pinnedLookup: NonNullable<import('node:https').RequestOptions['lookup']> = (hostname, opts, cb) => {
      const normalizedOpts = typeof opts === 'number' ? { family: opts, all: true as const, verbatim: true } : { ...opts, all: true as const, verbatim: true }
      dnsLookupCallback(hostname, normalizedOpts, (err, addresses) => {
        if (err) { (cb as (e: NodeJS.ErrnoException | null) => void)(err); return }
        if (!Array.isArray(addresses) || !addresses.length) {
          (cb as (e: Error) => void)(new SafeError('Could not resolve target host.'))
          return
        }
        for (const entry of addresses) {
          if (isPrivateOrLoopbackHost(entry.address)) {
            (cb as (e: Error) => void)(new SafeError('Target host resolved to a private or local network address.'))
            return
          }
        }
        if (typeof opts === 'object' && opts && opts.all) {
          (cb as (e: null, a: typeof addresses) => void)(null, addresses)
        } else {
          (cb as (e: null, addr: string, family: number) => void)(null, addresses[0].address, addresses[0].family)
        }
      })
    }

    const req = httpsRequest({
      hostname: target.hostname.replace(/^\[|\]$/g, ''),
      servername: target.hostname.replace(/^\[|\]$/g, ''),
      port: 443,
      path: `${target.pathname}${target.search}`,
      method: 'GET',
      headers: options.headers,
      lookup: pinnedLookup,
      timeout: options.timeoutMs ?? 30000
    }, res => {
      const headers = new Headers()
      for (const [k, v] of Object.entries(res.headers)) {
        if (Array.isArray(v)) for (const item of v) headers.append(k, item)
        else if (typeof v === 'string') headers.set(k, v)
      }
      const status = res.statusCode ?? 502
      const noBody = status === 204 || status === 304 || (status >= 300 && status < 400)
      if (noBody) res.resume()
      const webBody = noBody ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>)
      done(() => {
        if (options.signal) options.signal.removeEventListener('abort', onAbort)
        resolveResponse(new Response(webBody, { status, headers }))
      })
    })

    const onAbort = (): void => {
      req.destroy()
      done(() => rejectResponse(new SafeError('Request canceled.')))
    }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    req.on('timeout', () => {
      req.destroy()
      done(() => rejectResponse(new SafeError('Connection timed out.')))
    })
    req.on('error', err => {
      if (options.signal) options.signal.removeEventListener('abort', onAbort)
      done(() => rejectResponse(err))
    })
    req.end()
  })
}

/**
 * Fetches a public HTTPS URL with manual redirect + DNS-pinning IP validation so redirects can never reach
 * loopback, private, link-local, or cleartext HTTP hosts before validation runs.
 */
export async function fetchPublicHttps(
  rawUrl: string,
  accept: string,
  timeoutMs: number,
  maxRedirects = 5
): Promise<{ response: Response; finalUrl: URL }> {
  let current = validatePublicHttpsUrl(rawUrl)
  for (let hop = 0; hop <= maxRedirects; hop++) {
    let response: Response
    try {
      response = await pinnedHttpsFetch(current, {
        headers: { Accept: accept },
        timeoutMs
      })
    } catch (e) {
      if (e instanceof SafeError && /private|local network|public HTTPS/i.test(e.message)) throw e
      throw new SafeError('Could not connect to download server. Check your internet connection and try again.')
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      await response.body?.cancel().catch(() => {})
      if (!location) throw new SafeError('Plugin download returned an invalid redirect.')
      if (hop === maxRedirects) throw new SafeError('Plugin download exceeded maximum redirects.')
      let nextUrl: URL
      try {
        nextUrl = new URL(location, current)
      } catch {
        throw new SafeError('Plugin download redirected to an insecure URL.')
      }
      if (nextUrl.protocol !== 'https:' || nextUrl.username || nextUrl.password || (nextUrl.port && nextUrl.port !== '443')) {
        throw new SafeError('Plugin download redirected to an insecure URL.')
      }
      if (isPrivateOrLoopbackHost(nextUrl.hostname)) {
        throw new SafeError('Plugin download redirected to a private or local network address.')
      }
      current = nextUrl
      continue
    }

    let finalUrl: URL
    try {
      finalUrl = new URL(response.url || current.toString())
    } catch {
      await response.body?.cancel().catch(() => {})
      throw new SafeError('Plugin download redirected to an insecure URL.')
    }
    if (finalUrl.protocol !== 'https:' || finalUrl.username || finalUrl.password || (finalUrl.port && finalUrl.port !== '443')) {
      await response.body?.cancel().catch(() => {})
      throw new SafeError('Plugin download redirected to an insecure URL.')
    }
    if (isPrivateOrLoopbackHost(finalUrl.hostname)) {
      await response.body?.cancel().catch(() => {})
      throw new SafeError('Plugin download redirected to a private or local network address.')
    }
    return { response, finalUrl }
  }
  throw new SafeError('Plugin download exceeded maximum redirects.')
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function isContainedInside(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate))
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith('../') && !isAbsolute(rel)
}

function removeDirWithRetry(dir: string): void {
  if (!existsSync(dir)) return
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

/**
 * Safe zero-dependency ZIP extractor (STORE + DEFLATE) for `.avplugin` and `.zip` packages,
 * with Zip-Slip path traversal protection and actual-inflated-byte size / file-count limits.
 */
export function extractZipSafely(zipBuffer: Buffer, destDir: string, maxExtractedBytes = MAX_EXTRACTED_BYTES): void {
  // Find End of Central Directory record (signature 0x06054b50) scanning backwards from end.
  let eocd = -1
  const minPos = Math.max(0, zipBuffer.length - 65557)
  for (let i = zipBuffer.length - 22; i >= minPos; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new SafeError('File is not a valid .avplugin or .zip plugin archive.')

  const totalEntries = zipBuffer.readUInt16LE(eocd + 10)
  const cdOffset = zipBuffer.readUInt32LE(eocd + 16)
  if (totalEntries > MAX_ZIP_ENTRIES) throw new SafeError('Plugin archive contains too many files.')

  const root = resolve(destDir)
  mkdirSync(root, { recursive: true })
  let offset = cdOffset
  let extractedTotal = 0

  for (let idx = 0; idx < totalEntries; idx++) {
    if (offset + 46 > zipBuffer.length || zipBuffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new SafeError('Corrupted plugin archive.')
    }
    const method = zipBuffer.readUInt16LE(offset + 10)
    const declaredCrc = zipBuffer.readUInt32LE(offset + 16)
    const compressedSize = zipBuffer.readUInt32LE(offset + 20)
    const uncompressedSize = zipBuffer.readUInt32LE(offset + 24)
    const nameLen = zipBuffer.readUInt16LE(offset + 28)
    const extraLen = zipBuffer.readUInt16LE(offset + 30)
    const commentLen = zipBuffer.readUInt16LE(offset + 32)
    const localHeaderOffset = zipBuffer.readUInt32LE(offset + 42)
    const nextOffset = offset + 46 + nameLen + extraLen + commentLen
    if (nextOffset > zipBuffer.length) {
      throw new SafeError('Corrupted plugin archive.')
    }
    const rawName = zipBuffer.subarray(offset + 46, offset + 46 + nameLen).toString('utf8').replace(/\\/g, '/')
    offset = nextOffset

    if (!rawName || rawName.startsWith('/') || rawName.includes('\0')) {
      throw new SafeError('Plugin archive contains an unsafe file path.')
    }
    const target = resolve(root, rawName)
    const rel = relative(root, target)
    if (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../') || isAbsolute(rel)) {
      throw new SafeError('Plugin archive contains a path traversal entry.')
    }
    if (rawName.endsWith('/')) {
      try { mkdirSync(target, { recursive: true }) } catch { throw new SafeError('Corrupted plugin archive.') }
      continue
    }

    const remaining = maxExtractedBytes - extractedTotal
    if (uncompressedSize > remaining) throw new SafeError('Plugin archive exceeds maximum allowed size.')

    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new SafeError('Corrupted local entry in plugin archive.')
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    if (dataStart + compressedSize > zipBuffer.length) {
      throw new SafeError('Corrupted local entry in plugin archive.')
    }
    const compressed = zipBuffer.subarray(dataStart, dataStart + compressedSize)

    let data: Buffer
    if (method === 0) {
      if (compressed.length > remaining) throw new SafeError('Plugin archive exceeds maximum allowed size.')
      data = compressed
    } else if (method === 8) {
      try {
        data = inflateRawSync(compressed, { maxOutputLength: Math.max(1, remaining) })
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        if (code === 'ERR_BUFFER_TOO_LARGE') {
          throw new SafeError('Plugin archive exceeds maximum allowed size.')
        }
        throw new SafeError('Corrupted plugin archive.')
      }
    } else {
      throw new SafeError(`Unsupported plugin archive compression method (${method}).`)
    }

    extractedTotal += data.length
    if (extractedTotal > maxExtractedBytes) {
      throw new SafeError('Plugin archive exceeds maximum allowed size.')
    }
    if (declaredCrc !== 0 && crc32(data) !== declaredCrc) {
      throw new SafeError('Corrupted plugin archive (checksum mismatch).')
    }

    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, data)
    } catch {
      throw new SafeError('Could not extract plugin archive.')
    }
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
  private readonly opsLock = new Mutex()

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

  /** Scans `<userData>/plugins/` and starts every valid installed plugin in parallel isolated workers. */
  async loadInstalled(): Promise<InstalledPluginInfo[]> {
    if (!existsSync(this.pluginsDir)) return []
    const entries = readdirSync(this.pluginsDir)
    const tasks: Array<Promise<unknown>> = []
    for (const name of entries) {
      if (name.endsWith('.new') || name.endsWith('.bak')) continue
      const dir = join(this.pluginsDir, name)
      try {
        if (!statSync(dir).isDirectory()) continue
        const manifestPath = join(dir, 'manifest.json')
        if (!existsSync(manifestPath)) continue
        const manifest = validateManifest(JSON.parse(readFileSync(manifestPath, 'utf8')), dir)
        tasks.push(this.mount(manifest, dir))
      } catch {
        // One broken plugin folder must never prevent the app or other plugins from loading.
      }
    }
    await Promise.allSettled(tasks)
    return this.list()
  }

  private async mount(manifest: PluginManifest, dir: string): Promise<InstalledPluginInfo> {
    const prev = this.hosts.get(manifest.id)
    if (prev) {
      await prev.disposeAsync()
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

  /** Installs (or updates) a plugin from an unpacked local directory with atomic swap & rollback. */
  installFromFolder(folderPath: string): Promise<InstalledPluginInfo> {
    return this.opsLock.run(() => this.installFromFolderUnlocked(folderPath))
  }

  private async installFromFolderUnlocked(folderPath: string): Promise<InstalledPluginInfo> {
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
    const prevManifest = prev?.manifest
    const prevDir = prev?.pluginDir

    if (resolve(root) === resolve(dest)) {
      const installed = await this.mount(manifest, dest)
      if (installed.status === 'crashed') {
        throw new SafeError(installed.error || `Plugin "${manifest.name}" failed to initialize.`)
      }
      return installed
    }

    const stage = join(this.pluginsDir, `${manifest.id}.new`)
    const backup = join(this.pluginsDir, `${manifest.id}.bak`)
    removeDirWithRetry(stage)
    removeDirWithRetry(backup)

    // Copy into sibling staging directory first, rejecting symlinks so updates are safe & atomic.
    try {
      cpSync(root, stage, {
        recursive: true,
        filter: src => {
          try { return !lstatSync(src).isSymbolicLink() } catch { return false }
        }
      })
      validateManifest(rawManifest, stage)
    } catch (e) {
      removeDirWithRetry(stage)
      if (e instanceof SafeError) throw e
      throw new SafeError('Could not copy plugin files.')
    }

    if (prev) {
      await prev.disposeAsync()
      this.hosts.delete(manifest.id)
      this.hooks.onPluginUnloaded(manifest.id)
    }

    let hadExisting = false
    try {
      if (existsSync(dest)) {
        renameSync(dest, backup)
        hadExisting = true
      }
      renameSync(stage, dest)
    } catch {
      removeDirWithRetry(stage)
      if (hadExisting && !existsSync(dest) && existsSync(backup)) {
        try { renameSync(backup, dest) } catch { /* best effort */ }
      }
      if (prevManifest && prevDir && existsSync(prevDir)) {
        await this.mount(prevManifest, prevDir).catch(() => {})
      }
      throw new SafeError(`Could not install plugin "${manifest.name}" because files are in use.`)
    }

    const installed = await this.mount(manifest, dest)
    if (installed.status === 'crashed') {
      const failed = this.hosts.get(manifest.id)
      if (failed) {
        await failed.disposeAsync()
        this.hosts.delete(manifest.id)
        this.hooks.onPluginUnloaded(manifest.id)
      }
      // Roll back to previous working version when an update fails, or clean up a failed brand-new install.
      try {
        removeDirWithRetry(dest)
        if (hadExisting && existsSync(backup) && prevManifest) {
          renameSync(backup, dest)
          await this.mount(prevManifest, dest).catch(() => {})
        }
      } catch { /* best effort */ }
      throw new SafeError(installed.error || `Plugin "${manifest.name}" failed to initialize.`)
    }

    removeDirWithRetry(backup)
    return installed
  }

  /** Installs (or updates) a plugin from a local `.avplugin` or `.zip` archive. */
  installFromZip(zipPath: string): Promise<InstalledPluginInfo> {
    return this.opsLock.run(() => this.installFromZipUnlocked(zipPath))
  }

  private async installFromZipUnlocked(zipPath: string): Promise<InstalledPluginInfo> {
    if (!existsSync(zipPath) || !statSync(zipPath).isFile()) {
      throw new SafeError('Selected plugin file does not exist.')
    }
    if (!PLUGIN_ARCHIVE_EXT.test(zipPath)) {
      throw new SafeError('Plugin package must be a .avplugin or .zip file.')
    }
    const stat = statSync(zipPath)
    if (stat.size <= 0 || stat.size > MAX_ZIP_BYTES) {
      throw new SafeError('Plugin package is empty or exceeds the 25 MB limit.')
    }
    const stage = mkdtempSync(join(tmpdir(), 'argusview-plugin-zip-'))
    try {
      extractZipSafely(await readFile(zipPath), stage)
      return await this.installFromFolderUnlocked(stage)
    } finally {
      removeDirWithRetry(stage)
    }
  }

  /** Downloads a plugin `.avplugin`/`.zip` from an HTTPS release URL (e.g. GitHub Releases) and installs it. */
  installFromUrl(rawUrl: string, expectedSha256?: string): Promise<InstalledPluginInfo> {
    return this.opsLock.run(async () => {
      const parsed = validatePublicHttpsUrl(rawUrl)
      const wantedHash = typeof expectedSha256 === 'string' && expectedSha256.trim() ? expectedSha256.trim().toLowerCase() : ''
      if (wantedHash && !/^[a-f0-9]{64}$/.test(wantedHash)) {
        throw new SafeError('Invalid plugin SHA-256 checksum.')
      }

      const stage = mkdtempSync(join(tmpdir(), 'argusview-plugin-url-'))
      try {
        const { response } = await fetchPublicHttps(parsed.toString(), 'application/zip, application/octet-stream', 30000)
        if (!response.ok || !response.body) {
          await response.body?.cancel().catch(() => {})
          throw new SafeError(`Could not download plugin (HTTP ${response.status}).`)
        }
        const len = Number(response.headers.get('content-length') ?? '0')
        if (len > MAX_ZIP_BYTES) {
          await response.body.cancel().catch(() => {})
          throw new SafeError('Plugin download exceeds the 25 MB limit.')
        }

        const chunks: Uint8Array[] = []
        let total = 0
        const reader = response.body.getReader()
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            total += value.length
            if (total > MAX_ZIP_BYTES) {
              await reader.cancel().catch(() => {})
              throw new SafeError('Plugin download exceeds the 25 MB limit.')
            }
            chunks.push(value)
          }
        } catch (e) {
          await reader.cancel().catch(() => {})
          if (e instanceof SafeError) throw e
          throw new SafeError('Plugin download was interrupted. Please try again.')
        }
        const buf = Buffer.concat(chunks)
        if (wantedHash) {
          const actualHash = createHash('sha256').update(buf).digest('hex')
          if (actualHash !== wantedHash) {
            throw new SafeError('Plugin integrity check failed (SHA-256 mismatch). Refusing to install.')
          }
        }
        const zipFile = join(stage, 'plugin.zip')
        await writeFile(zipFile, buf)
        return await this.installFromZipUnlocked(zipFile)
      } finally {
        removeDirWithRetry(stage)
      }
    })
  }

  /** Stops and removes an installed plugin package along with any saved sources belonging to it. */
  uninstall(pluginId: string): Promise<boolean> {
    return this.opsLock.run(async () => {
      const clean = pluginId.trim().toLowerCase()
      if (!PLUGIN_ID_RE.test(clean) || RESERVED_PLUGIN_IDS.has(clean)) return false
      const dir = join(this.pluginsDir, clean)
      if (!isContainedInside(this.pluginsDir, dir)) return false

      const host = this.hosts.get(clean)
      const hostDir = host?.pluginDir
      if (host) {
        await host.disposeAsync()
        this.hosts.delete(clean)
        this.hooks.onPluginUnloaded(clean)
      }
      const existed = !!host || existsSync(dir)
      if (existed) {
        for (const rec of this.sourceVault.byProvider(clean)) {
          await this.sourceVault.remove(rec.instanceId)
        }
        removeDirWithRetry(dir)
        if (hostDir && resolve(hostDir) !== resolve(dir) && isContainedInside(this.pluginsDir, hostDir)) {
          removeDirWithRetry(hostDir)
        }
      }
      return existed
    })
  }

  /** Stops every running plugin worker (wiping in-RAM secrets on sign-out) without unregistering installed plugins. */
  stopAllWorkers(): void {
    for (const host of this.hosts.values()) host.dispose()
  }

  disposeAll(): void {
    for (const host of this.hosts.values()) host.dispose()
    this.hosts.clear()
  }
}

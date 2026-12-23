// Provider-agnostic recorded event clip downloader and thumbnail helper.
// Delegates clip URL authorization and thumbnail retrieval to the owning CameraProvider via SourceManager.
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type { History } from './core/provider'
import { isPrivateOrLoopbackHost, pinnedHttpsFetch } from './plugins/manager'
import type { SourceManager } from './sources'

const MAX_CLIP_BYTES = 50 * 1024 * 1024
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

export type Allowed = () => boolean

/** Validates a provider-resolved clip URL (public HTTPS only, default port, no embedded credentials or fragments). */
export function trustedClipUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim())
    if (u.protocol !== 'https:' || u.username || u.password || u.hash || (u.port && u.port !== '443')) return null
    if (isPrivateOrLoopbackHost(u.hostname)) return null
    return u.toString()
  } catch {
    return null
  }
}

export function safeClipError(error: unknown): string {
  const msg = error instanceof Error ? error.message : String(error ?? '')
  return msg
    .replace(/https?:\/\/\S+/gi, 'https://…')
    .replace(/\b\d{1,3}(\.\d{1,3}){3}(:\d+)?\b/g, '…')
    .slice(0, 180) || 'Recording unavailable'
}

export function retryableClipError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error ?? '')
  const name = error instanceof Error ? error.name : ''
  return name === 'TimeoutError' || /502|503|504|UNAVAILABLE|DEADLINE_EXCEEDED|timed out|ECONNRESET/i.test(msg)
}

export async function link(
  sources: SourceManager,
  sessionMarker: () => string,
  event: History,
  allowed: Allowed,
  status: (m: string) => void,
  timing: (m: string) => void
): Promise<string> {
  const session = sessionMarker()
  if (!session) throw new Error('Session unavailable')
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!allowed() || session !== sessionMarker()) throw new Error('Playback canceled')
    try {
      const began = performance.now()
      status(attempt === 0 ? 'Connecting to recording…' : 'Retrying connection…')
      const url = await sources.resolveClipUrl(event)
      if (!trustedClipUrl(url)) throw new Error('No trusted direct clip URL')
      timing(`Link total: ${Math.round(performance.now() - began)} ms`)
      if (!allowed() || session !== sessionMarker()) throw new Error('Playback canceled')
      return url
    } catch (e) {
      if (attempt !== 0 || !retryableClipError(e) || !allowed() || session !== sessionMarker()) throw e
      timing('Retry: ' + safeClipError(e))
      await sleep(750)
    }
  }
  throw new Error('Recording request failed')
}

export async function load(
  sources: SourceManager,
  sessionMarker: () => string,
  event: History,
  directory: string,
  allowed: Allowed,
  status: (m: string) => void,
  timing: (m: string) => void
): Promise<string> {
  const session = sessionMarker()
  if (!session) throw new Error('Session unavailable')
  const valid: Allowed = () => allowed() && session === sessionMarker()
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!valid()) throw new Error('Playback canceled')
    try {
      const start = performance.now()
      status(attempt === 0 ? 'Requesting authorized recording…' : 'Retrying recording (2 of 2)…')
      const url = await sources.resolveClipUrl(event)
      const linked = performance.now()
      timing(`Link total: ${Math.round(linked - start)} ms`)
      if (!valid()) throw new Error('Playback canceled')
      status('Loading recorded video…')
      const file = await download(url, directory, valid)
      timing(`Video download: ${Math.round(performance.now() - linked)} ms`)
      return file
    } catch (e) {
      if (attempt !== 0 || !retryableClipError(e) || !valid()) throw e
      timing('Retry: ' + safeClipError(e))
      status('Temporary connection issue. Retrying…')
      await sleep(750)
    }
  }
  throw new Error('Recording request failed')
}

export async function download(raw: string, directory: string, allowed: Allowed): Promise<string> {
  const url = trustedClipUrl(raw)
  if (!url) throw new Error('No trusted direct clip URL')
  if (!allowed()) throw new Error('Playback canceled')
  mkdirSync(directory, { recursive: true })
  const result = join(directory, `event-${randomUUID()}.mp4`)
  let complete = false
  try {
    const response = await pinnedHttpsFetch(new URL(url), { headers: { Accept: 'video/mp4, application/octet-stream' }, timeoutMs: 45000 })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Clip HTTP ${response.status}`) }
    const length = Number(response.headers.get('content-length') ?? '-1')
    if (!response.body || length > MAX_CLIP_BYTES) { await response.body?.cancel().catch(() => {}); throw new Error('Clip unavailable or too large') }
    const type = (response.headers.get('content-type') ?? '').toLowerCase()
    if (!type.startsWith('video/mp4') && !type.startsWith('application/octet-stream')) { await response.body.cancel(); throw new Error('Response is not MP4 media') }
    const handle = await open(result, 'w')
    let bytes = 0
    try {
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.length
        if (!allowed() || bytes > MAX_CLIP_BYTES) { await reader.cancel(); throw new Error('Playback canceled or clip too large') }
        await handle.write(value)
      }
    } finally {
      await handle.close()
    }
    if (bytes < 12) throw new Error('Empty clip')
    const fd = openSync(result, 'r')
    const header = Buffer.alloc(4)
    try { readSync(fd, header, 0, 4, 4) } finally { closeSync(fd) }
    if (header.toString('latin1') !== 'ftyp') throw new Error('Response is not a recognized MP4 file')
    if (!allowed()) throw new Error('Playback canceled')
    complete = true
    return result
  } finally {
    if (!complete) rmSync(result, { force: true })
  }
}

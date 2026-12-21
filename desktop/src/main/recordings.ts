// Ports of RecordingLoader and the network half of EventClip.
import { randomUUID } from 'node:crypto'
import { closeSync, mkdirSync, openSync, readSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { nativeImage } from 'electron'
import { retryable, safeError, thumbnailUrl, trusted } from './core/eventClip'
import type { History } from './core/vivint'
import type { SessionVault } from './vault'

const MAX_CLIP_BYTES = 50 * 1024 * 1024
const MAX_THUMB_BYTES = 2 * 1024 * 1024
const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms))

export type Allowed = () => boolean

export async function link(vault: SessionVault, event: History, allowed: Allowed, status: (m: string) => void, timing: (m: string) => void): Promise<string> {
  const session = vault.sessionMarker()
  if (!session) throw new Error('Vivint session unavailable')
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!allowed() || session !== vault.sessionMarker()) throw new Error('Playback canceled')
    try {
      const began = performance.now()
      status(attempt === 0 ? 'Connecting to recording…' : 'Retrying connection…')
      const url = await vault.use(c => c.resolveHistoryClip(event, timing), event.sourceId)
      timing(`Link total (including session queue): ${Math.round(performance.now() - began)} ms`)
      if (!allowed() || session !== vault.sessionMarker()) throw new Error('Playback canceled')
      return url
    } catch (e) {
      if (attempt !== 0 || !retryable(e) || !allowed() || session !== vault.sessionMarker()) throw e
      timing('Retry: ' + safeError(e))
      await sleep(750)
    }
  }
  throw new Error('Recording request failed')
}

export async function load(vault: SessionVault, event: History, directory: string, allowed: Allowed, status: (m: string) => void, timing: (m: string) => void): Promise<string> {
  const session = vault.sessionMarker()
  if (!session) throw new Error('Vivint session unavailable')
  const valid: Allowed = () => allowed() && session === vault.sessionMarker()
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!valid()) throw new Error('Playback canceled')
    try {
      const start = performance.now()
      status(attempt === 0 ? 'Requesting authorized recording…' : 'Retrying recording (2 of 2)…')
      const url = await vault.use(c => c.resolveHistoryClip(event, timing), event.sourceId)
      const linked = performance.now()
      timing(`Link total (including session queue): ${Math.round(linked - start)} ms`)
      if (!valid()) throw new Error('Playback canceled')
      status('Loading recorded video…')
      const file = await download(url, directory, valid)
      timing(`Video download: ${Math.round(performance.now() - linked)} ms`)
      return file
    } catch (e) {
      if (attempt !== 0 || !retryable(e) || !valid()) throw e
      timing('Retry: ' + safeError(e))
      status('Temporary connection issue. Retrying…')
      await sleep(750)
    }
  }
  throw new Error('Recording request failed')
}

export async function download(raw: string, directory: string, allowed: Allowed): Promise<string> {
  const url = trusted(raw)
  if (!url) throw new Error('No trusted direct clip URL')
  if (!allowed()) throw new Error('Playback canceled')
  mkdirSync(directory, { recursive: true })
  const result = join(directory, `event-${randomUUID()}.mp4`)
  let complete = false
  try {
    const response = await fetch(url, { headers: { Accept: 'video/mp4, application/octet-stream' }, redirect: 'manual', signal: AbortSignal.timeout(45000) })
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Clip HTTP ${response.status} (no redirect or credential forwarding)`) }
    const length = Number(response.headers.get('content-length') ?? '-1')
    if (!response.body || length > MAX_CLIP_BYTES) throw new Error('Clip unavailable or too large')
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

async function fetchThumbnail(provider: string, raw: string, allowed: Allowed, maxWidth: number, maxHeight: number): Promise<string> {
  const u = thumbnailUrl(provider, raw)
  if (!u || !allowed()) throw new Error('Thumbnail source unavailable')
  const response = await fetch(u, { headers: { Accept: 'image/jpeg, image/png, image/webp' }, redirect: 'manual', signal: AbortSignal.timeout(30000) })
  if (!response.ok) { await response.body?.cancel(); throw new Error(`Thumbnail HTTP ${response.status}`) }
  const length = Number(response.headers.get('content-length') ?? '-1')
  if (!response.body || length > MAX_THUMB_BYTES) throw new Error('Thumbnail unavailable or too large')
  const type = (response.headers.get('content-type') ?? '').toLowerCase()
  if (!['image/jpeg', 'image/png', 'image/webp', 'application/octet-stream'].some(t => type.startsWith(t))) {
    await response.body.cancel()
    throw new Error('Thumbnail response is not supported image media')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.length
    if (!allowed() || total > MAX_THUMB_BYTES) { await reader.cancel(); throw new Error('Thumbnail canceled or too large') }
    chunks.push(value)
  }
  const bytes = Buffer.concat(chunks)
  if (!allowed()) throw new Error('Thumbnail canceled')
  const image = nativeImage.createFromBuffer(bytes)
  if (!image.isEmpty()) {
    const { width, height } = image.getSize()
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192) throw new Error('Unsupported image dimensions')
    const scale = Math.min(1, maxWidth / width, maxHeight / height)
    const output = scale < 1 ? image.resize({ width: Math.round(width * scale), height: Math.round(height * scale), quality: 'good' }) : image
    return 'data:image/jpeg;base64,' + output.toJPEG(82).toString('base64')
  }
  // WebP is decoded by the renderer; check the container signature before passing it through.
  if (bytes.length > 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'data:image/webp;base64,' + bytes.toString('base64')
  throw new Error('Thumbnail image decode failed')
}

export async function thumbnail(event: History, allowed: Allowed, compact = false): Promise<string> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (!allowed()) throw new Error('Thumbnail canceled')
    try {
      return await fetchThumbnail(event.storageProvider, event.thumbnail, allowed, compact ? 480 : 1280, compact ? 270 : 720)
    } catch (e) {
      if (attempt !== 0 || !retryable(e) || !allowed()) throw e
      await sleep(400)
    }
  }
  throw new Error('Thumbnail unavailable')
}

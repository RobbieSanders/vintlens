import Hls, { FetchLoader } from 'hls.js'

export interface HlsOptions {
  live: boolean
  liveSyncSeconds?: number
  onError: (fatal: string) => void
  onFirstFrame?: () => void
  onWarning?: (details: string) => void
}

/** hls.js player for local DVR buffers and local event clips served over vlmedia://. */
export function attachHls(video: HTMLVideoElement, url: string, options: HlsOptions): () => void {
  const hls = new Hls({
    loader: FetchLoader,
    enableWorker: true,
    lowLatencyMode: false,
    liveSyncDuration: options.liveSyncSeconds ?? 5,
    liveMaxLatencyDuration: options.live ? 60 * 60 : undefined,
    maxBufferLength: options.live ? 15 : 30,
    backBufferLength: options.live ? 120 : 60,
    maxBufferHole: 0.5,
    nudgeMaxRetry: 6,
    manifestLoadingMaxRetry: 4,
    levelLoadingMaxRetry: 4,
    fragLoadingMaxRetry: 4
  })
  let firstFrame = false
  let recovering = false
  let resumeAfterRecovery = true
  let destroyed = false
  const recoveryTimes: number[] = []
  const netRecoveryTimes: number[] = []
  const onFrame = (): void => {
    if (destroyed || firstFrame) return
    if (video.readyState >= 2 && video.currentTime > 0) {
      firstFrame = true
      video.removeEventListener('timeupdate', onFrame)
      options.onFirstFrame?.()
    }
  }
  video.addEventListener('timeupdate', onFrame)
  // play() issued at MANIFEST_PARSED can be aborted while media attaches; retry once when playable.
  const onCanPlay = (): void => { if (!destroyed && !firstFrame && video.paused) video.play().catch(() => {}) }
  const onRecoveryCanPlay = (): void => { if (!destroyed && resumeAfterRecovery) video.play().catch(() => {}) }
  video.addEventListener('canplay', onCanPlay, { once: true })
  hls.on(Hls.Events.ERROR, (_event, data) => {
    if (destroyed) return
    options.onWarning?.(`${data.fatal ? 'fatal ' : ''}${data.type}/${data.details}${data.error ? ' ' + data.error.message : ''}`)
    if (!data.fatal) return
    const now = performance.now()
    if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
      while (netRecoveryTimes.length && now - netRecoveryTimes[0] > 30000) netRecoveryTimes.shift()
      const last = netRecoveryTimes[netRecoveryTimes.length - 1] ?? 0
      if (netRecoveryTimes.length < 3 && now - last >= 1500) {
        netRecoveryTimes.push(now)
        hls.startLoad()
        return
      }
    }
    if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
      while (recoveryTimes.length && now - recoveryTimes[0] > 30000) recoveryTimes.shift()
      const last = recoveryTimes[recoveryTimes.length - 1] ?? 0
      if (recoveryTimes.length < 3 && now - last >= 2000) {
        recoveryTimes.push(now)
        resumeAfterRecovery = !video.paused || !firstFrame
        recovering = true
        hls.recoverMediaError()
        return
      }
    }
    options.onError(String(data.details ?? data.type))
  })
  hls.on(Hls.Events.MANIFEST_PARSED, () => { if (!destroyed) video.play().catch(() => {}) })
  // recoverMediaError() re-attaches the media element, which pauses it; resume afterwards unless user paused DVR.
  hls.on(Hls.Events.MEDIA_ATTACHED, () => {
    if (destroyed || !recovering) return
    recovering = false
    video.removeEventListener('canplay', onRecoveryCanPlay)
    video.addEventListener('canplay', onRecoveryCanPlay, { once: true })
  })
  hls.loadSource(url)
  hls.attachMedia(video)
  return () => {
    destroyed = true
    video.removeEventListener('timeupdate', onFrame)
    video.removeEventListener('canplay', onCanPlay)
    video.removeEventListener('canplay', onRecoveryCanPlay)
    hls.destroy()
    video.removeAttribute('src')
    try { video.load() } catch { /* detached */ }
  }
}

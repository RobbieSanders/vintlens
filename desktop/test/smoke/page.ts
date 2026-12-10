import { attachHls } from '../../src/renderer/src/media/hls'
import { MsePlayer } from '../../src/renderer/src/media/mse'

const state: Record<string, unknown> = { dvrFrames: 0, dvrError: null, dvrSeekable: 0, dvrSeekOk: false }
const players: Record<string, MsePlayer> = {}

declare global { interface Window { startLive(name: string, url: string, openedAt: number): void; startDvr(url: string): void; report(): unknown } }

window.startLive = (name, url, openedAt) => {
  const video = document.getElementById(name) as HTMLVideoElement
  const player = new MsePlayer(video, url, {
    unsupported: mime => { state[name + 'Error'] = 'unsupported ' + mime },
    failed: reason => { state[name + 'Error'] = reason },
    ended: () => { state[name + 'Error'] = state[name + 'Error'] ?? 'ended' },
    ready: codecs => { state[name + 'Codecs'] = codecs }
  })
  players[name] = player
  player.start()
  // Time from opening the stream to the first decoded frame (camera switch latency).
  const timer = window.setInterval(() => {
    if (player.frames() > 0) { state[name + 'FirstFrameMs'] = Date.now() - openedAt; window.clearInterval(timer) }
  }, 20)
}

window.startDvr = url => {
  const video = document.getElementById('dvr') as HTMLVideoElement
  attachHls(video, url, {
    live: true, liveSyncSeconds: 8,
    onError: details => { state.dvrError = details },
    onWarning: details => console.log('dvr hls ' + details),
    onFirstFrame: () => {
      setTimeout(() => {
        // Rewind 5 seconds within the seekable window, as the DVR timeline does.
        if (video.seekable.length) {
          const target = Math.max(video.seekable.start(0), video.currentTime - 5)
          video.currentTime = target
          setTimeout(() => { state.dvrSeekOk = Math.abs(video.currentTime - target) < 2.5 && !video.paused }, 1500)
        }
      }, 1500)
    }
  })
}

window.report = () => {
  for (const [name, player] of Object.entries(players)) { state[name + 'Frames'] = player.frames(); state[name + 'HasAudio'] = player.hasAudio() }
  const dvrVideo = document.getElementById('dvr') as HTMLVideoElement
  state.dvrFrames = dvrVideo.getVideoPlaybackQuality().totalVideoFrames
  state.dvrSeekable = dvrVideo.seekable.length ? Number((dvrVideo.seekable.end(0) - dvrVideo.seekable.start(0)).toFixed(1)) : 0
  return state
}

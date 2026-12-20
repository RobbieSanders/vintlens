import { api, message } from '../api'

/** Returns the active live video element or TV-style playback canvas inside `container`. */
export function activeFrameSource(container: ParentNode | null): HTMLVideoElement | HTMLCanvasElement | null {
  if (!container) return null
  const decoded = container.querySelector('canvas.live-canvas') as HTMLCanvasElement | null
  if (decoded && decoded.style.display === 'block') return decoded
  return (container.querySelector('video.live-video:not([data-dvr])') ?? container.querySelector('video')) as HTMLVideoElement | null
}

/** Saves the picture currently shown (video element, or the TV-style playback canvas) as a PNG. */
export async function saveSnapshot(video: HTMLVideoElement | HTMLCanvasElement | null, cameraName: string): Promise<string> {
  const width = video instanceof HTMLVideoElement ? video.videoWidth : video?.width ?? 0
  const height = video instanceof HTMLVideoElement ? video.videoHeight : video?.height ?? 0
  if (!video || !width || (video instanceof HTMLVideoElement && video.readyState < 2)) return 'No video frame to save yet.'
  try {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')!.drawImage(video, 0, 0)
    const saved = await api.saveSnapshot(canvas.toDataURL('image/png'), cameraName)
    return saved ? `Snapshot saved: ${saved}` : 'Snapshot not saved.'
  } catch (e) {
    return message(e)
  }
}

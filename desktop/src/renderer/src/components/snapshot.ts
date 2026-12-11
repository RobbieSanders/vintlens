import { api, message } from '../api'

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

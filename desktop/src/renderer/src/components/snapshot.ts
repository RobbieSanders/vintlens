import { api, message } from '../api'

/** Saves the frame currently shown in a video element as a PNG (asks where to save). */
export async function saveSnapshot(video: HTMLVideoElement | null, cameraName: string): Promise<string> {
  if (!video || video.readyState < 2 || !video.videoWidth) return 'No video frame to save yet.'
  try {
    const canvas = document.createElement('canvas')
    canvas.width = video.videoWidth
    canvas.height = video.videoHeight
    canvas.getContext('2d')!.drawImage(video, 0, 0)
    const saved = await api.saveSnapshot(canvas.toDataURL('image/png'), cameraName)
    return saved ? `Snapshot saved: ${saved}` : 'Snapshot not saved.'
  } catch (e) {
    return message(e)
  }
}

// Live diagnostics dialogs shared by several settings categories.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { drawBoxes } from '../../components/boxes'
import { Dialog, Hint, TextDialog } from '../../components/ui'
import { str, useApp, type AppContext } from '../../state'
import { display, engineReport, n, v } from '../../../../shared/reports'

export async function testNotification(app: AppContext, delayed: boolean, cameraKey?: string): Promise<void> {
  if (!app.allCameras.length) { app.setStatus('No available cameras.'); return }
  try {
    app.setStatus(delayed ? 'Scheduling test…' : 'Testing notification and popup…')
    const result = await api.testAlert(delayed, cameraKey)
    app.setStatus(result)
    if (!delayed) for (let i = 1; i <= 5; i++) window.setTimeout(() => { void api.testResult().then(r => app.setStatus(r)) }, i * 1000)
  } catch (e) { app.setStatus(message(e)) }
}

export function EngineDiagnostics(props: { onClose: () => void }): React.JSX.Element {
  const app = useApp()
  const [body, setBody] = useState('Loading…')
  useEffect(() => {
    const tick = (): void => { void api.diagnostics().then(d => setBody(engineReport(d, str(app.prefs.alerts, 'detectionEngine', 'Buffered') === 'Live')), () => props.onClose()) }
    tick()
    const t = window.setInterval(tick, 1000)
    return () => window.clearInterval(t)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  return <TextDialog title="Detection engine diagnostics" text={body} onClose={props.onClose} />
}

export function MotionTest(props: { camera: string; onClose: () => void }): React.JSX.Element {
  const app = useApp()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [details, setDetails] = useState('Starting frame analysis…')
  const [score, setScore] = useState(0)
  const [error, setError] = useState('')
  const ai = str(app.prefs.alerts, 'localDetectionMode', 'Basic motion') === 'AI person'
  const live = str(app.prefs.alerts, 'detectionEngine', 'Buffered') === 'Live'

  useEffect(() => {
    let open = true
    api.motionTest(true).catch(e => { setError(message(e)) })
    const tick = async (): Promise<void> => {
      try {
        const d = await api.diagnostics()
        if (!open) return
        const prefix = ai ? 'ai51' : 'basic51'
        setScore(n(d, prefix + 'Score'))
        const last = n(d, 'motionLastFrame'), movement = n(d, prefix + 'Last')
        setDetails(`${v(d, 'localMotion', 'Starting')}\nEngine: ${v(d, 'liveEngine54', 'Not started')}${live ? ` · Last frame age: ${n(d, 'liveFrameAge54')} ms` : ''}`
          + `\nMode: ${ai ? 'AI person' : 'Basic motion'} · ${ai ? 'Person confidence' : 'Movement'}: ${n(d, prefix + 'Score')}% / ${n(d, prefix + 'Threshold')}%`
          + `\nFrames: ${n(d, 'motionFrames')} · Unique: ${n(d, 'motionUniqueFrames')} · Repeated: ${n(d, 'motionDuplicateFrames')}`
          + `\nDecode failures: ${n(d, 'motionDecodeFailures')} · AI inference: ${n(d, 'personInferenceMs')} ms`
          + `\n${ai ? 'Valid AI candidates: ' : 'People: '}${n(d, 'personCount')} · Last frame: ${last === 0 ? 'None' : display(last)}`
          + `\nLast detection: ${movement === 0 ? 'None' : display(movement)}\n${ai ? 'Highest person confidence: ' : 'Highest movement: '}${n(d, prefix + 'Peak')}%`
          + `\n${ai ? 'AI' : 'Basic'} detections: ${n(d, prefix + 'Detections')} · Notifications: ${n(d, prefix + 'Delivered')}`
          + `\nLast result: ${v(d, prefix + 'Decision', 'No detection in this mode')}\nCurrent error: ${v(d, 'motionActiveError53', 'None')}\nPrevious error: ${v(d, 'motionLastError', 'None')}`
          + `\nAI status: ${v(d, 'personRuntimeStatus', 'Not started')}`
          + (ai ? `\nAI validation: ${v(d, 'aiValidation52', 'Waiting for frame')}\nConfirmation: ${n(d, 'aiConfirm52')}/${n(d, 'aiRequired53') || 2} · Confirmed present: ${d.values.aiPresent53 ? 'Yes' : 'No'} · Rejected: ${n(d, 'aiRejected52')}`
            + `\nSource: ${v(d, 'aiSource52', 'Waiting')} · ${v(d, 'aiNightState52', 'Night enhancement pending')}` : ''))
        const sample = await api.motionSample()
        const c = canvas.current
        if (!open || !c) return
        const ctx = c.getContext('2d')!
        if (!sample) { ctx.clearRect(0, 0, c.width, c.height); return }
        if (c.width !== sample.width || c.height !== sample.height) { c.width = sample.width; c.height = sample.height }
        const image = ctx.createImageData(sample.width, sample.height)
        for (let i = 0, j = 0; i < sample.pixels.length; i += 3, j += 4) { image.data[j] = sample.pixels[i]; image.data[j + 1] = sample.pixels[i + 1]; image.data[j + 2] = sample.pixels[i + 2]; image.data[j + 3] = 255 }
        ctx.putImageData(image, 0, 0)
        drawBoxes(ctx, sample.boxes)
      } catch (e) { if (open) setError(message(e)) }
    }
    const t = window.setInterval(() => void tick(), 1000)
    void tick()
    return () => { open = false; window.clearInterval(t); void api.motionTest(false) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Dialog title={`Local detection test · ${props.camera}`} onClose={props.onClose} wide>
      {error && <div className="hint" style={{ color: 'var(--danger)' }}>{error}</div>}
      <canvas ref={canvas} className="sample" width={640} height={360} aria-label="Latest locally analyzed camera sample with detection boxes" />
      <div className="meter"><div style={{ width: `${Math.max(0, Math.min(100, score))}%` }} /></div>
      <pre>{details}</pre>
      <Hint>Keep this window open and in front while testing. Test mode does not send notifications.</Hint>
    </Dialog>
  )
}

// Live diagnostics dialogs shared by several settings categories.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../../api'
import { drawBoxes, drawZone } from '../../components/boxes'
import { Dialog, Hint, TextDialog } from '../../components/ui'
import { str, useApp, type AppContext } from '../../state'
import { display, engineReport, n, v } from '../../../../shared/reports'
import { parseZone, zoneSummary } from '../../../../shared/zones'

export async function testNotification(app: AppContext, delayed: boolean, cameraKey?: string): Promise<void> {
  if (!app.allCameras.length) { app.setStatus('No available cameras.'); return }
  try {
    app.setStatus(delayed ? 'Scheduling test…' : 'Testing notification and popup…')
    const result = await api.testAlert(delayed, cameraKey)
    app.setStatus(result)
    if (!delayed) for (let i = 1; i <= 5; i++) window.setTimeout(() => { void api.testResult().then(r => app.setStatus(r), () => {}) }, i * 1000)
  } catch (e) { app.setStatus(message(e)) }
}

export function EngineDiagnostics(props: { onClose: () => void }): React.JSX.Element {
  const app = useApp()
  const [body, setBody] = useState('Loading…')
  const latest = useRef({ alerts: app.prefs.alerts, cameras: app.allCameras, onClose: props.onClose })
  latest.current = { alerts: app.prefs.alerts, cameras: app.allCameras, onClose: props.onClose }
  useEffect(() => {
    let alive = true
    const tick = (): void => {
      void Promise.all([api.diagnostics(), api.motionStatuses().catch(() => [])]).then(([d, list]) => {
        if (!alive) return
        const { alerts, cameras } = latest.current
        const base = engineReport(d, str(alerts, 'detectionEngine', 'Live') === 'Live')
        if (!list.length) { setBody(base); return }
        const camLines = list.map(s => {
          const name = cameras.find(c => c.key === s.cameraKey)?.name ?? s.cameraKey
          return `• ${name}: ${s.state} (${s.mode}, ${s.engine})${s.fps > 0 ? ` · ${s.fps} fps` : ''}${s.inferenceMs > 0 ? ` · ${s.inferenceMs} ms` : ''} · ${s.status}${s.error ? ` · Error: ${s.error}` : ''}`
        }).join('\n')
        setBody(`${base}\n\nPER-CAMERA MONITORS (${list.length})\n${camLines}`)
      }, () => { if (alive) latest.current.onClose() })
    }
    tick()
    const t = window.setInterval(tick, 1000)
    return () => { alive = false; window.clearInterval(t) }
  }, [])
  return <TextDialog title="Live engine details" text={body} onClose={props.onClose} />
}

export function MotionTest(props: { cameraKey: string; camera: string; zoneRaw?: string; onClose: () => void }): React.JSX.Element {
  const app = useApp()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [details, setDetails] = useState('Starting…')
  const [headline, setHeadline] = useState('Connecting to the camera…')
  const [showTech, setShowTech] = useState(false)
  const [score, setScore] = useState(0)
  const [error, setError] = useState('')
  const modeRaw = str(app.prefs.alerts, 'localDetectionMode:' + props.cameraKey, '') || str(app.prefs.alerts, 'localDetectionMode', 'AI person')
  const ai = modeRaw !== 'Basic motion'
  const live = str(app.prefs.alerts, 'detectionEngine', 'Live') === 'Live'
  const zone = parseZone(props.zoneRaw)

  useEffect(() => {
    let open = true
    let timer: number | null = null
    const tick = async (): Promise<void> => {
      let hasSample = false
      try {
        const d = await api.diagnostics()
        if (!open) return
        const prefix = ai ? 'ai51' : 'basic51'
        setScore(n(d, prefix + 'Score'))
        const last = n(d, 'motionLastFrame'), movement = n(d, prefix + 'Last')
        const sample = await api.motionSample()
        if (!open) return
        hasSample = !!sample
        const counts = { person: 0, vehicle: 0, animal: 0 }
        for (const b of sample?.boxes ?? []) counts[b.label ?? 'person']++
        const plural = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`
        const seen = [
          counts.person ? plural(counts.person, 'person', 'people') : '',
          counts.vehicle ? plural(counts.vehicle, 'vehicle', 'vehicles') : '',
          counts.animal ? plural(counts.animal, 'animal', 'animals') : ''
        ].filter(Boolean)
        setHeadline(!sample ? 'Waiting for the first picture…'
          : ai ? (seen.length ? `Seeing ${seen.join(', ')} right now` : 'Nothing detected right now. Walk in front of the camera to try it.')
          : (n(d, prefix + 'Score') > 0 ? `Movement: ${n(d, prefix + 'Score')}%` : 'No movement right now'))
        setDetails(`${v(d, 'localMotion', 'Starting')}\nEngine: ${v(d, 'liveEngine54', 'Not started')}${live ? ` · Frame age: ${n(d, 'liveFrameAge54')} ms` : ''} · Zone: ${zoneSummary(props.zoneRaw)}`
          + `\nMode: ${ai ? 'Local AI (640×360)' : 'Basic motion'} · ${ai ? 'Confidence' : 'Movement'}: ${n(d, prefix + 'Score')}% / ${n(d, prefix + 'Threshold')}%`
          + `\nFrames: ${n(d, 'motionFrames')} · Unique: ${n(d, 'motionUniqueFrames')} · Inference: ${n(d, 'personInferenceMs')} ms`
          + (ai ? `\nVisible now: ${counts.person} person, ${counts.vehicle} vehicle, ${counts.animal} animal · Peak: ${n(d, prefix + 'Peak')}%` : `\nMovement peak: ${n(d, prefix + 'Peak')}%`)
          + `\nLast frame: ${last === 0 ? 'None' : display(last)} · Last detection: ${movement === 0 ? 'None' : display(movement)}`
          + `\nDetections: ${n(d, prefix + 'Detections')} · Alerts sent: ${n(d, prefix + 'Delivered')} · Last: ${v(d, prefix + 'Decision', 'None')}`
          + `\nAI engine: ${v(d, 'personRuntimeStatus', 'Starting…')}`
          + (ai ? `\nValidation: ${v(d, 'aiValidation52', 'Waiting for frame')} · Streak: ${n(d, 'aiConfirm52')}/${n(d, 'aiRequired53') || 2} · Confirmed: ${d.values.aiPresent53 ? 'Yes' : 'No'} · Rejected: ${n(d, 'aiRejected52')}`
            + `\nSource: ${v(d, 'aiSource52', 'Waiting')} · ${v(d, 'aiNightState52', 'Pending')}` : '')
          + (v(d, 'motionActiveError53', 'None') !== 'None' ? `\nError: ${v(d, 'motionActiveError53', 'None')}` : ''))
        const c = canvas.current
        if (open && c) {
          const ctx = c.getContext('2d')!
          if (!sample) {
            ctx.clearRect(0, 0, c.width, c.height)
          } else {
            if (c.width !== sample.width || c.height !== sample.height) { c.width = sample.width; c.height = sample.height }
            const image = ctx.createImageData(sample.width, sample.height)
            for (let i = 0, j = 0; i < sample.pixels.length; i += 3, j += 4) { image.data[j] = sample.pixels[i]; image.data[j + 1] = sample.pixels[i + 1]; image.data[j + 2] = sample.pixels[i + 2]; image.data[j + 3] = 255 }
            ctx.putImageData(image, 0, 0)
            drawZone(ctx, zone)
            drawBoxes(ctx, sample.boxes)
          }
        }
      } catch (e) {
        if (open) setError(message(e))
      } finally {
        if (open) timer = window.setTimeout(() => void tick(), hasSample ? 1000 : 350)
      }
    }
    void (async () => {
      try {
        await api.motionTest(true, props.cameraKey)
        if (open) void tick()
      } catch (e) {
        if (open) setError(message(e))
      }
    })()
    return () => {
      open = false
      if (timer !== null) window.clearTimeout(timer)
      void api.motionTest(false).catch(() => {})
    }
  }, [props.cameraKey, props.zoneRaw, ai, live]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Dialog title={`Live test · ${props.camera}`} onClose={props.onClose} wide>
      {error && <div className="hint" style={{ color: 'var(--danger)' }}>{error}</div>}
      <canvas ref={canvas} className="sample" width={640} height={360} aria-label="What ArgusView sees right now, with boxes around anything it recognizes" />
      <div className="test-headline">{headline}</div>
      <div className="meter" title={ai ? 'How sure ArgusView is' : 'How much is moving'}><div style={{ width: `${Math.max(0, Math.min(100, score))}%` }} /></div>
      <Hint>Boxes show what ArgusView recognizes. The bar shows how {ai ? 'sure it is' : 'much is moving'}. No alerts are sent while this window is open.</Hint>
      <button type="button" className="more-toggle" aria-expanded={showTech} onClick={() => setShowTech(v => !v)}>
        <span className="more-caret" aria-hidden="true">›</span>Technical details
      </button>
      {showTech && <pre>{details}</pre>}
    </Dialog>
  )
}

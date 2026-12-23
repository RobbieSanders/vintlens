import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { markIcon } from '../icons'
import { Icon, renderIcon } from './Icon'

function hasTextChild(node: ReactNode): boolean {
  if (typeof node === 'string') return node.trim().length > 0
  if (typeof node === 'number') return true
  if (Array.isArray(node)) return node.some(hasTextChild)
  return false
}

export function Button(props: { children: ReactNode; onClick?: () => void; onMouseEnter?: () => void; disabled?: boolean; primary?: boolean; className?: string; title?: string; autoFocus?: boolean }): React.JSX.Element {
  const iconOnly = !hasTextChild(props.children)
  return (
    <button type="button" className={`btn${props.primary ? ' primary' : ''}${props.className ? ' ' + props.className : ''}`} onClick={props.onClick} onMouseEnter={props.onMouseEnter} disabled={props.disabled}
      title={props.title} aria-label={iconOnly ? props.title : undefined} autoFocus={props.autoFocus}>
      {props.children}
    </button>
  )
}

export function Toggle(props: { label: string; checked: boolean; onChange: (value: boolean) => void; disabled?: boolean; description?: string; icon?: ReactNode }): React.JSX.Element {
  return (
    <div role="switch" aria-checked={props.checked} aria-label={props.label} tabIndex={props.disabled ? -1 : 0} className={`toggle${props.disabled ? ' disabled' : ''}`}
      onClick={() => !props.disabled && props.onChange(!props.checked)}
      onKeyDown={e => { if (!props.disabled && (e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); props.onChange(!props.checked) } }}>
      {props.icon && <span className="row-icon" aria-hidden="true">{renderIcon(props.icon)}</span>}
      <span className="toggle-text">
        <span className="toggle-label">{props.label}</span>
        {props.description && <span className="toggle-sub">{props.description}</span>}
      </span>
      <span className={`switch${props.checked ? ' on' : ''}`} />
    </div>
  )
}

export function Section(props: { children: ReactNode }): React.JSX.Element {
  return <div className="section">{props.children}</div>
}

export function Hint(props: { children: ReactNode }): React.JSX.Element {
  return <div className="hint">{props.children}</div>
}

// Built-in open-standard providers get their own glyph; every external connector plugin shares one.
const PROVIDER_GLYPH: Record<string, string> = { rtsp: '⌁', onvif: '◎', bridge: '⇄' }
const PLUGIN_GLYPH = '✦'

/** Compact, low-key pill naming the camera source (shown only when more than one source exists). */
export function SourceTag(props: { name: string; providerId?: string; className?: string }): React.JSX.Element | null {
  if (!props.name) return null
  const provider = (props.providerId ?? '').toLowerCase()
  const builtIn = provider in PROVIDER_GLYPH
  // Plugin ids are arbitrary, so they never become class names (avoids clashing with app CSS).
  const kind = builtIn ? provider : provider ? 'plugin' : ''
  return (
    <span className={`source-tag${kind ? ' ' + kind : ''}${props.className ? ' ' + props.className : ''}`} title={`Source: ${props.name}`}>
      <span className="source-tag-glyph" aria-hidden="true">{builtIn ? PROVIDER_GLYPH[provider] : provider ? PLUGIN_GLYPH : '•'}</span>
      <span className="source-tag-text">{props.name}</span>
    </span>
  )
}

export function Heading(props: { title: string; status?: string; back?: { label: string; onClick: () => void; onMouseEnter?: () => void }; actions?: ReactNode; tag?: ReactNode }): React.JSX.Element {
  return (
    <>
      <div className="heading-row">
        {props.back && <Button className="back" onClick={props.back.onClick} onMouseEnter={props.back.onMouseEnter} title={props.back.label}><Icon name="chevronLeft" size={15} /> {props.back.label}</Button>}
        <img src={markIcon} alt="" />
        <h1>{props.title}</h1>
        {props.tag}
        {props.actions}
        <span className="brand">ARGUSVIEW</span>
      </div>
      <div className="status">{props.status ?? ''}</div>
    </>
  )
}

export function Progress(): React.JSX.Element { return <div className="progress" /> }
export function Spinner(): React.JSX.Element { return <div className="spinner" /> }

/** Shared mount-state ref helper to guard async state updates after unmount. */
export function useMountedRef(): RefObject<boolean> {
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  return mounted
}

/** Shared modal focus trap + focus restoration on unmount. */
export function useFocusTrap(containerRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const prev = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const trap = (e: KeyboardEvent): void => {
      if (e.key !== 'Tab') return
      const root = containerRef.current
      if (!root) return
      const focusable = [...root.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')]
        .filter(el => el.offsetParent !== null)
      if (!focusable.length) return
      const first = focusable[0], last = focusable[focusable.length - 1]
      if (e.shiftKey ? (document.activeElement === first || !root.contains(document.activeElement)) : (document.activeElement === last || !root.contains(document.activeElement))) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
    }
    window.addEventListener('keydown', trap, true)
    return () => { window.removeEventListener('keydown', trap, true); prev?.focus() }
  }, [containerRef])
}

export function Dialog(props: { title: string; children: ReactNode; onClose: () => void; actions?: ReactNode; wide?: boolean }): React.JSX.Element {
  const onCloseRef = useRef(props.onClose)
  const dialogRef = useRef<HTMLDivElement>(null)
  onCloseRef.current = props.onClose
  useFocusTrap(dialogRef)
  useEffect(() => {
    const key = (e: KeyboardEvent): void => { if (e.key === 'Escape') { e.stopPropagation(); onCloseRef.current() } }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [])
  return (
    <div className="backdrop" onMouseDown={e => { if (e.target === e.currentTarget) props.onClose() }}>
      <div ref={dialogRef} className="dialog glass" role="dialog" aria-modal="true" aria-label={props.title} style={props.wide ? { width: 'min(860px, 94vw)' } : undefined}>
        <h4>{props.title}</h4>
        <div className="body">{props.children}</div>
        <div className="actions">{props.actions ?? <Button onClick={props.onClose} autoFocus>Close</Button>}</div>
      </div>
    </div>
  )
}

export function TextDialog(props: { title: string; text: string; onClose: () => void; onRefresh?: () => void }): React.JSX.Element {
  return (
    <Dialog title={props.title} onClose={props.onClose} wide actions={<>
      {props.onRefresh && <Button onClick={props.onRefresh}>Refresh</Button>}
      <Button onClick={props.onClose} autoFocus>Close</Button>
    </>}>
      <pre>{props.text}</pre>
    </Dialog>
  )
}

export function ChoiceDialog(props: { title: string; options: string[]; details?: string[]; selected?: string; onChoose: (value: string, index: number) => void; onClose: () => void }): React.JSX.Element {
  return (
    <Dialog title={props.title} onClose={props.onClose} actions={<Button onClick={props.onClose}>Cancel</Button>}>
      <div role="radiogroup" aria-label={props.title}>
        {props.options.map((option, i) => (
          <div key={`${option}-${i}`} tabIndex={0} role="radio" aria-checked={option === props.selected} className={`choice${option === props.selected ? ' selected' : ''}`} onClick={() => props.onChoose(option, i)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); props.onChoose(option, i) } }}>
            <span className="choice-mark" aria-hidden="true" />
            <span className="choice-text">
              <span className="choice-label">{option}</span>
              {props.details?.[i] && <span className="choice-sub">{props.details[i]}</span>}
            </span>
          </div>
        ))}
      </div>
    </Dialog>
  )
}

export function MultiChoiceDialog(props: { title: string; options: string[]; checked: boolean[]; onSave: (checked: boolean[]) => void; onClose: () => void }): React.JSX.Element {
  const [checked, setChecked] = useState(props.checked)
  const toggleAt = (i: number): void => setChecked(c => c.map((v, j) => (j === i ? !v : v)))
  return (
    <Dialog title={props.title} onClose={props.onClose} actions={<><Button onClick={props.onClose}>Cancel</Button><Button primary onClick={() => props.onSave(checked)}>Save</Button></>}>
      {props.options.map((option, i) => (
        <div key={`${option}-${i}`} tabIndex={0} role="checkbox" aria-checked={checked[i]} className={`choice${checked[i] ? ' selected' : ''}`}
          onClick={() => toggleAt(i)}
          onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleAt(i) } }}>
          <span className={`multi-check${checked[i] ? ' on' : ''}`} aria-hidden="true">{checked[i] && <Icon name="check" size={13} strokeWidth={2.2} />}</span>{option}
        </div>
      ))}
    </Dialog>
  )
}

export function TimeDialog(props: { title: string; minute: number; onSave: (minute: number) => void; onClose: () => void; disallowMinute?: number; disallowMessage?: string }): React.JSX.Element {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const initial = (() => {
    const raw = Number.isFinite(props.minute) ? props.minute : 0
    const norm = ((Math.round(raw) % 1440) + 1440) % 1440
    const h24 = Math.floor(norm / 60)
    return { hour: h24 % 12 === 0 ? 12 : h24 % 12, min: norm % 60, period: (h24 >= 12 ? 'PM' : 'AM') as 'AM' | 'PM' }
  })()
  const [hour, setHour] = useState(initial.hour)
  const [min, setMin] = useState(initial.min)
  const [period, setPeriod] = useState<'AM' | 'PM'>(initial.period)
  const toMinute = (h: number, m: number, p: 'AM' | 'PM'): number => ((h % 12) + (p === 'PM' ? 12 : 0)) * 60 + m
  const selectedMinute = toMinute(hour, min, period)
  const clash = props.disallowMinute !== undefined && selectedMinute === props.disallowMinute
  const canSave = !clash
  const save = (): void => { if (canSave) props.onSave(selectedMinute) }

  const stepHour = (dir: 1 | -1): void => setHour(h => ((h - 1 + dir + 12) % 12) + 1)
  const stepMin = (dir: 1 | -1): void => setMin(m => {
    // Snap to the 5-minute grid: from :07 up goes to :10, down goes to :05.
    const next = dir > 0 ? Math.floor(m / 5) * 5 + 5 : Math.ceil(m / 5) * 5 - 5
    return ((next % 60) + 60) % 60
  })
  const fmt = (total: number): string => {
    const h24 = Math.floor(total / 60)
    return `${h24 % 12 === 0 ? 12 : h24 % 12}:${pad(total % 60)} ${h24 >= 12 ? 'PM' : 'AM'}`
  }
  const presets = [6 * 60, 7 * 60, 8 * 60, 21 * 60, 22 * 60, 23 * 60]
  const pickPreset = (total: number): void => {
    const h24 = Math.floor(total / 60)
    setHour(h24 % 12 === 0 ? 12 : h24 % 12); setMin(total % 60); setPeriod(h24 >= 12 ? 'PM' : 'AM')
  }

  // Native non-passive wheel listeners so scrolling over a block steps it without scrolling the dialog.
  const hourRef = useRef<HTMLDivElement>(null)
  const minRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const bind = (el: HTMLDivElement | null, step: (dir: 1 | -1) => void): (() => void) => {
      if (!el) return () => undefined
      const onWheel = (e: WheelEvent): void => { if (e.deltaY === 0) return; e.preventDefault(); step(e.deltaY < 0 ? 1 : -1) }
      el.addEventListener('wheel', onWheel, { passive: false })
      return () => el.removeEventListener('wheel', onWheel)
    }
    const a = bind(hourRef.current, stepHour)
    const b = bind(minRef.current, stepMin)
    return () => { a(); b() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement) && !(e.target instanceof HTMLSelectElement)) { e.preventDefault(); save() }
  }
  const errId = clash ? 'time-dialog-error' : undefined
  return (
    <Dialog title={props.title} onClose={props.onClose} actions={<><Button onClick={props.onClose}>Cancel</Button>
      <Button primary disabled={!canSave} onClick={save}>Save</Button></>}>
      <div className={`time-picker${clash ? ' invalid' : ''}`} onKeyDown={onKeyDown} role="group" aria-label={`${props.title}: ${fmt(selectedMinute)}`}>
        <div className="time-block" ref={hourRef}>
          <label className="time-label" htmlFor="time-hour">Hour</label>
          <button type="button" className="time-step" onClick={() => stepHour(1)} aria-label="Next hour" tabIndex={-1}>▲</button>
          <select id="time-hour" className="time-select" value={hour} autoFocus aria-invalid={clash || undefined} aria-describedby={errId}
            onChange={e => setHour(Number(e.target.value))}>
            {Array.from({ length: 12 }, (_, i) => i + 1).map(h => <option key={h} value={h}>{h}</option>)}
          </select>
          <button type="button" className="time-step" onClick={() => stepHour(-1)} aria-label="Previous hour" tabIndex={-1}>▼</button>
        </div>
        <div className="time-block time-colon" aria-hidden="true"><span className="time-label">&nbsp;</span><span className="time-spacer" /><span className="time-colon-mark">:</span></div>
        <div className="time-block" ref={minRef}>
          <label className="time-label" htmlFor="time-minute">Minute</label>
          <button type="button" className="time-step" onClick={() => stepMin(1)} aria-label="Later by 5 minutes" tabIndex={-1}>▲</button>
          <select id="time-minute" className="time-select" value={min} aria-invalid={clash || undefined} aria-describedby={errId}
            onChange={e => setMin(Number(e.target.value))}>
            {Array.from({ length: 60 }, (_, i) => i).map(m => <option key={m} value={m}>{pad(m)}</option>)}
          </select>
          <button type="button" className="time-step" onClick={() => stepMin(-1)} aria-label="Earlier by 5 minutes" tabIndex={-1}>▼</button>
        </div>
        <div className="time-block time-period">
          <span className="time-label" id="time-period-label">AM / PM</span>
          <span className="time-spacer" aria-hidden="true" />
          <div className="time-ampm" role="radiogroup" aria-labelledby="time-period-label">
            {(['AM', 'PM'] as const).map(p => (
              <button key={p} type="button" role="radio" aria-checked={period === p} className={period === p ? 'on' : ''}
                onClick={() => setPeriod(p)}>{p}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="time-presets" role="group" aria-label="Quick pick">
        <span className="time-presets-label">Quick pick</span>
        {presets.map(total => {
          const blocked = props.disallowMinute === total
          return (
            <button key={total} type="button" className={`time-chip${total === selectedMinute ? ' on' : ''}`} disabled={blocked}
              title={blocked ? (props.disallowMessage ?? 'Start and end times can’t be the same.') : undefined}
              onClick={() => pickPreset(total)}>{fmt(total)}</button>
          )
        })}
      </div>
      {clash && <div id="time-dialog-error" className="field-error time-error" role="alert">{props.disallowMessage ?? 'Start and end times can’t be the same.'}</div>}
    </Dialog>
  )
}

export function ConfirmDialog(props: { title: string; message: string; confirm: string; onConfirm: () => void; onClose: () => void }): React.JSX.Element {
  return (
    <Dialog title={props.title} onClose={props.onClose} actions={<><Button onClick={props.onClose} autoFocus>Cancel</Button><Button className="danger" onClick={props.onConfirm}>{props.confirm}</Button></>}>
      <div className="hint">{props.message}</div>
    </Dialog>
  )
}

/** Six-digit (or verification-code) entry with an on-screen keypad and keyboard digits. */
export function Keypad(props: { value: string; max: number; onChange: (value: string) => void; onSubmit?: () => void; disabled?: boolean; label: string }): React.JSX.Element {
  const { value, max, onChange, onSubmit, disabled } = props
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (disabled || e.ctrlKey || e.metaKey || e.altKey || (e.target instanceof HTMLInputElement)) return
      if (/^[0-9]$/.test(e.key)) { if (value.length < max) onChange(value + e.key); e.preventDefault() }
      else if (e.key === 'Backspace') { onChange(value.slice(0, -1)); e.preventDefault() }
      else if (e.key === 'Delete') onChange('')
      else if (e.key === 'Enter' && onSubmit && value.length === max) {
        const target = e.target as HTMLElement | null
        // Let explicitly focused buttons (e.g. Cancel, Back, Reset) handle their own Enter click.
        if (target?.tagName === 'BUTTON' && !target.closest('.keypad')) return
        e.preventDefault()
        onSubmit()
      }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [value, max, onChange, onSubmit, disabled])
  const press = (k: string): void => {
    if (disabled) return
    if (k === 'Clear') onChange('')
    else if (k === '⌫') onChange(value.slice(0, -1))
    else if (value.length < max) onChange(value + k)
  }
  return (
    <>
      <div className="pin-display" aria-label={props.label}>{'•'.repeat(value.length) || ' '}</div>
      <div className="hint">{props.label} · {value.length}/{max}</div>
      <div className="keypad">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'Clear', '0', '⌫'].map(k => (
          <Button key={k} onClick={() => press(k)} disabled={disabled} title={k === '⌫' ? 'Delete digit' : k}>{k}</Button>
        ))}
      </div>
    </>
  )
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now())
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), intervalMs); return () => window.clearInterval(t) }, [intervalMs])
  return now
}

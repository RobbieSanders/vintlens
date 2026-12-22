// Shared media-player chrome (recorded clip player + single live camera): compact dock buttons,
// a custom-styled scrubber with a filled progress track, and colored status pills.
import type { CSSProperties, ReactNode } from 'react'
import { Icon, type IconName } from './Icon'

export function PBtn(props: {
  icon?: IconName; iconStyle?: CSSProperties; label?: ReactNode; title?: string; children?: ReactNode
  onClick?: () => void; onMouseEnter?: () => void; disabled?: boolean; on?: boolean; className?: string; autoFocus?: boolean
}): React.JSX.Element {
  const iconOnly = props.label === undefined && props.children === undefined
  return (
    <button type="button" className={`plyr-btn${props.on ? ' on' : ''}${iconOnly ? ' icon-only' : ''}${props.className ? ' ' + props.className : ''}`}
      onClick={props.onClick} onMouseEnter={props.onMouseEnter} disabled={props.disabled} title={props.title}
      aria-label={iconOnly ? props.title : undefined} aria-pressed={props.on === undefined ? undefined : props.on} autoFocus={props.autoFocus}>
      {props.icon && <Icon name={props.icon} size={16} style={props.iconStyle} />}
      {props.label !== undefined && <span className="lbl">{props.label}</span>}
      {props.children}
    </button>
  )
}

/** Rewind / forward glyph (forward mirrors the rewind icon). */
export const FORWARD: CSSProperties = { transform: 'scaleX(-1)' }

export function Scrubber(props: { max: number; value: number; step: number; label: string; disabled?: boolean; onChange: (value: number) => void }): React.JSX.Element {
  const max = Math.max(1, props.max)
  const p = Math.max(0, Math.min(1, props.value / max))
  return (
    <input type="range" className="plyr-range" min={0} max={max} step={props.step} value={props.value} disabled={props.disabled}
      aria-label={props.label} onChange={e => props.onChange(Number(e.target.value))}
      style={{ '--pct': `${(p * 100).toFixed(3)}%`, '--p': p.toFixed(5) } as CSSProperties} />
  )
}

export type PillTone = 'live' | 'replay' | 'paused' | 'busy' | 'warn' | 'bad' | 'rec' | 'idle'

export function StatusPill(props: { tone: PillTone; children: ReactNode; title?: string }): React.JSX.Element {
  return <span className={`plyr-pill ${props.tone}`} title={props.title}><span className="plyr-dot" aria-hidden="true" />{props.children}</span>
}

// Shared helpers and dialog host for the settings category screens.
import { useState, type ReactNode, type Ref } from 'react'
import { ChoiceDialog, TextDialog, TimeDialog, Toggle } from '../../components/ui'
import { Icon, renderIcon } from '../../components/Icon'
import { bool, str, useApp } from '../../state'
import type { PrefScope, PrefValue } from '../../../../shared/types'

export const LIVE = 'Live camera'
export const RECORDING = 'Prefer recording (snapshot/live fallback)'
export const SNAPSHOT = 'Event snapshot'
export const TEXT = 'Text only'
export const previewLabel = (v: string): string => (v === RECORDING ? 'Recorded clip' : v === SNAPSHOT ? 'Snapshot photo' : v === LIVE ? 'Live video' : 'Text only')
export const previewMode = (alerts: Record<string, PrefValue>): string => {
  const saved = str(alerts, 'previewMode', '')
  if (saved === 'Prefer recording (live fallback)') return RECORDING
  if ([LIVE, RECORDING, SNAPSHOT, TEXT].includes(saved)) return saved
  return bool(alerts, 'livePreview', false) ? LIVE : TEXT
}

/**
 * A settings group: a distinct header band (icon badge, title, one-line description, optional actions)
 * that visibly owns the rows nested in the body beneath it.
 */
export function SettingsCard(props: {
  children: ReactNode
  title?: string
  titleContent?: ReactNode
  eyebrow?: ReactNode
  icon?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  tone?: 'hero'
  className?: string
  cardRef?: Ref<HTMLElement>
}): React.JSX.Element {
  const hasHead = !!(props.title || props.titleContent)
  const cls = ['settings-card', 'kit-card', props.tone, hasHead ? 'has-head' : '', props.className].filter(Boolean).join(' ')
  return (
    <section ref={props.cardRef} className={cls} aria-label={props.title}>
      {hasHead && (
        <header className="card-head settings-card-head">
          {props.icon && <span className="card-icon" aria-hidden="true">{renderIcon(props.icon, 18)}</span>}
          <div className="card-head-text">
            {props.eyebrow && <div className="card-eyebrow">{props.eyebrow}</div>}
            <h3 className="card-title">{props.titleContent ?? props.title}</h3>
            {props.description && <div className="card-desc">{props.description}</div>}
          </div>
          {props.actions && <div className="card-head-actions">{props.actions}</div>}
        </header>
      )}
      <div className="settings-card-body">{props.children}</div>
    </section>
  )
}

/** Segmented tab bar for splitting a dense settings page into a few calm, focused areas. */
export function SettingsTabs<T extends string>(props: { value: T; tabs: { value: T; label: string; icon?: ReactNode; badge?: string }[]; onChange: (value: T) => void; label: string }): React.JSX.Element {
  const move = (dir: number): void => {
    const i = props.tabs.findIndex(t => t.value === props.value)
    const next = props.tabs[(i + dir + props.tabs.length) % props.tabs.length]
    props.onChange(next.value)
    requestAnimationFrame(() => document.getElementById(`stab-${next.value}`)?.focus())
  }
  return (
    <div className="settings-tabs" role="tablist" aria-label={props.label}
      onKeyDown={e => { if (e.key === 'ArrowRight') { e.preventDefault(); move(1) } else if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1) } }}>
      {props.tabs.map(t => {
        const on = t.value === props.value
        return (
          <button key={t.value} id={`stab-${t.value}`} type="button" role="tab" aria-selected={on} tabIndex={on ? 0 : -1}
            className={`settings-tab${on ? ' on' : ''}`} onClick={() => props.onChange(t.value)}>
            {t.icon && <span className="settings-tab-icon" aria-hidden="true">{renderIcon(t.icon, 15)}</span>}
            <span>{t.label}</span>
            {t.badge && <span className="settings-tab-badge">{t.badge}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function SettingRow(props: { title: string; subtitle?: string; value?: string; onClick: () => void; disabled?: boolean; icon?: ReactNode }): React.JSX.Element {
  return (
    <button type="button" className="setting-row" disabled={props.disabled} onClick={props.onClick}>
      {props.icon && <span className="row-icon" aria-hidden="true">{renderIcon(props.icon)}</span>}
      <span className="setting-text">
        <span className="setting-title">{props.title}</span>
        {props.subtitle && <span className="setting-sub">{props.subtitle}</span>}
      </span>
      {props.value !== undefined && <span className="setting-pill">{props.value}</span>}
      <span className="setting-chev" aria-hidden="true"><Icon name="chevronRight" size={15} /></span>
    </button>
  )
}

/** Inline row with a segmented picker — best for 2–4 short, mutually exclusive choices. */
export function SegmentRow<T extends string | number>(props: {
  title: string
  subtitle?: string
  icon?: ReactNode
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  disabled?: boolean
}): React.JSX.Element {
  return (
    <div className={`segment-row${props.disabled ? ' disabled' : ''}`}>
      {props.icon && <span className="row-icon" aria-hidden="true">{renderIcon(props.icon)}</span>}
      <span className="setting-text">
        <span className="setting-title">{props.title}</span>
        {props.subtitle && <span className="setting-sub">{props.subtitle}</span>}
      </span>
      <div className="segmented" role="radiogroup" aria-label={props.title}>
        {props.options.map(o => (
          <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === props.value} disabled={props.disabled}
            className={o.value === props.value ? 'on' : ''} onClick={() => props.onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Collapsible group that tucks rarely-needed options out of the way. */
export function MoreOptions(props: { label?: string; children: ReactNode; defaultOpen?: boolean }): React.JSX.Element {
  const [open, setOpen] = useState(!!props.defaultOpen)
  return (
    <div className={`more-options${open ? ' open' : ''}`}>
      <button type="button" className="more-toggle" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <span className="more-caret" aria-hidden="true"><Icon name="chevronRight" size={14} /></span>
        {props.label ?? 'More options'}
      </button>
      {open && <div className="more-body">{props.children}</div>}
    </div>
  )
}

/** Small inline group label inside a card. */
export function Subhead(props: { children: ReactNode }): React.JSX.Element {
  return <div className="subhead">{props.children}</div>
}

export interface Choice { title: string; options: string[]; details?: string[]; selected?: string; apply: (value: string, index: number) => void }

export interface Kit {
  a: Record<string, PrefValue>
  s: Record<string, PrefValue>
  set(scope: PrefScope, key: string, value: PrefValue): void
  toggle(label: string, key: string, def: boolean, description?: string): React.JSX.Element
  toggleSecurity(label: string, key: string, def: boolean, description?: string): React.JSX.Element
  pick(title: string, key: string, values: string[], fallback: string, subtitle?: string): React.JSX.Element
  ask(choice: Choice): void
  askTime(title: string, key: string, minute: number, disallowMinute?: number): void
  showText(title: string, body: string, refresh?: () => void): void
}

export function useKit(): { kit: Kit; dialogs: React.JSX.Element } {
  const app = useApp()
  const a = app.prefs.alerts, s = app.prefs.security
  const [choice, setChoice] = useState<Choice | null>(null)
  const [time, setTime] = useState<{ title: string; minute: number; key: string; disallowMinute?: number } | null>(null)
  const [text, setText] = useState<{ title: string; body: string; refresh?: () => void } | null>(null)
  const set = (scope: PrefScope, key: string, value: PrefValue): void => { void app.setPref(scope, key, value) }
  const strict = str(s, 'mode', 'balanced') === 'strict'
  const kit: Kit = {
    a, s, set,
    toggle: (label, key, def, description) => <Toggle label={label} description={description} checked={bool(a, key, def)} onChange={v => set('alerts', key, v)} />,
    toggleSecurity: (label, key, def, description) => {
      const lockedByStrict = strict && key !== 'keepAwake' && key !== 'floatingControls' && key !== 'contentProtection'
      const effectiveChecked = lockedByStrict
        ? (key === 'notification' ? false : key === 'sleep' ? true : bool(s, key, def))
        : bool(s, key, def)
      return <Toggle label={label} description={description} checked={effectiveChecked} disabled={lockedByStrict} onChange={v => set('security', key, v)} />
    },
    pick: (title, key, values, fallback, subtitle) => (
      <SettingRow title={title} subtitle={subtitle} value={str(a, key, fallback)}
        onClick={() => setChoice({ title, options: values, selected: str(a, key, fallback), apply: v => set('alerts', key, v) })} />
    ),
    ask: value => setChoice(value),
    askTime: (title, key, minute, disallowMinute) => setTime({ title, minute, key, disallowMinute }),
    showText: (title, body, refresh) => setText({ title, body, refresh })
  }
  const dialogs = <>
    {choice && <ChoiceDialog title={choice.title} options={choice.options} details={choice.details} selected={choice.selected} onClose={() => setChoice(null)} onChoose={(v, i) => { setChoice(null); choice.apply(v, i) }} />}
    {time && <TimeDialog title={time.title} minute={time.minute} disallowMinute={time.disallowMinute} onClose={() => setTime(null)} onSave={m => { set('alerts', time.key, m); setTime(null) }} />}
    {text && <TextDialog title={text.title} text={text.body} onClose={() => setText(null)} onRefresh={text.refresh} />}
  </>
  return { kit, dialogs }
}

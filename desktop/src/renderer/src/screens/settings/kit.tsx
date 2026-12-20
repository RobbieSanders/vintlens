// Shared helpers and dialog host for the settings category screens.
import { useState, type ReactNode } from 'react'
import { ChoiceDialog, TextDialog, TimeDialog, Toggle } from '../../components/ui'
import { bool, str, useApp } from '../../state'
import type { PrefScope, PrefValue } from '../../../../shared/types'

export const LIVE = 'Live camera'
export const RECORDING = 'Prefer recording (snapshot/live fallback)'
export const SNAPSHOT = 'Event snapshot'
export const TEXT = 'Text only'
export const previewLabel = (v: string): string => (v === RECORDING ? 'Recorded video (preferred)' : v === SNAPSHOT ? 'Event photo' : v === LIVE ? 'Live video' : 'Text only')
export const previewMode = (alerts: Record<string, PrefValue>): string => {
  const saved = str(alerts, 'previewMode', '')
  if (saved === 'Prefer recording (live fallback)') return RECORDING
  if ([LIVE, RECORDING, SNAPSHOT, TEXT].includes(saved)) return saved
  return bool(alerts, 'livePreview', false) ? LIVE : TEXT
}

export function SettingsCard(props: { children: ReactNode }): React.JSX.Element {
  return <div className="settings-card">{props.children}</div>
}

export function SettingRow(props: { title: string; subtitle?: string; value?: string; onClick: () => void; disabled?: boolean }): React.JSX.Element {
  return (
    <button type="button" className="setting-row" disabled={props.disabled} onClick={props.onClick}>
      <span className="setting-text">
        <span className="setting-title">{props.title}</span>
        {props.subtitle && <span className="setting-sub">{props.subtitle}</span>}
      </span>
      {props.value !== undefined && <span className="setting-pill">{props.value}</span>}
    </button>
  )
}

export interface Choice { title: string; options: string[]; selected?: string; apply: (value: string, index: number) => void }

export interface Kit {
  a: Record<string, PrefValue>
  s: Record<string, PrefValue>
  set(scope: PrefScope, key: string, value: PrefValue): void
  toggle(label: string, key: string, def: boolean): React.JSX.Element
  toggleSecurity(label: string, key: string, def: boolean): React.JSX.Element
  pick(title: string, key: string, values: string[], fallback: string, subtitle?: string): React.JSX.Element
  ask(choice: Choice): void
  askTime(title: string, key: string, minute: number): void
  showText(title: string, body: string, refresh?: () => void): void
}

export function useKit(): { kit: Kit; dialogs: React.JSX.Element } {
  const app = useApp()
  const a = app.prefs.alerts, s = app.prefs.security
  const [choice, setChoice] = useState<Choice | null>(null)
  const [time, setTime] = useState<{ title: string; minute: number; key: string } | null>(null)
  const [text, setText] = useState<{ title: string; body: string; refresh?: () => void } | null>(null)
  const set = (scope: PrefScope, key: string, value: PrefValue): void => { void app.setPref(scope, key, value) }
  const strict = str(s, 'mode', 'balanced') === 'strict'
  const kit: Kit = {
    a, s, set,
    toggle: (label, key, def) => <Toggle label={label} checked={bool(a, key, def)} onChange={v => set('alerts', key, v)} />,
    toggleSecurity: (label, key, def) =>
      <Toggle label={label} checked={bool(s, key, def)} disabled={strict && key !== 'keepAwake' && key !== 'floatingControls' && key !== 'contentProtection'} onChange={v => set('security', key, v)} />,
    pick: (title, key, values, fallback, subtitle) => (
      <SettingRow title={title} subtitle={subtitle} value={str(a, key, fallback)}
        onClick={() => setChoice({ title, options: values, selected: str(a, key, fallback), apply: v => set('alerts', key, v) })} />
    ),
    ask: value => setChoice(value),
    askTime: (title, key, minute) => setTime({ title, minute, key }),
    showText: (title, body, refresh) => setText({ title, body, refresh })
  }
  const dialogs = <>
    {choice && <ChoiceDialog title={choice.title} options={choice.options} selected={choice.selected} onClose={() => setChoice(null)} onChoose={(v, i) => { setChoice(null); choice.apply(v, i) }} />}
    {time && <TimeDialog title={time.title} minute={time.minute} onClose={() => setTime(null)} onSave={m => { set('alerts', time.key, m); setTime(null) }} />}
    {text && <TextDialog title={text.title} text={text.body} onClose={() => setText(null)} onRefresh={text.refresh} />}
  </>
  return { kit, dialogs }
}

// One-click confirmation for a plugin opened from a link or a double-clicked .avplugin file.
// Nothing is ever installed silently: the user confirms here, and the settings PIN is checked inline.
import { useEffect, useRef, useState } from 'react'
import { api, message } from '../api'
import type { InstalledPluginInfo, PendingPluginInstall } from '../../../shared/types'
import { Button, Keypad, Progress, useFocusTrap, useMountedRef } from './ui'
import { Icon } from './Icon'

type Phase = 'confirm' | 'pin' | 'checking' | 'installing' | 'error'

const baseName = (p: string): string => p.split(/[\\/]/).pop() || p

export function PluginInstallPrompt(props: {
  pending: PendingPluginInstall
  onCancel: () => void
  onInstalled: (installed: InstalledPluginInfo, plugins: InstalledPluginInfo[]) => void
}): React.JSX.Element {
  const { pending } = props
  const [phase, setPhase] = useState<Phase>('confirm')
  const [pin, setPin] = useState('')
  const [pinError, setPinError] = useState('')
  const [error, setError] = useState('')
  const alive = useMountedRef()
  const busyRef = useRef(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  useFocusTrap(dialogRef)

  const busy = phase === 'checking' || phase === 'installing'
  const filename = pending.filename || (pending.kind === 'file' ? baseName(pending.path) : 'plugin.avplugin')

  const cancel = (): void => { if (!busy && !busyRef.current) props.onCancel() }
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel
  useEffect(() => {
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      e.stopPropagation(); e.preventDefault()
      if (phase === 'pin') { setPhase('confirm'); setPin(''); setPinError('') } else cancelRef.current()
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [phase])

  const install = async (): Promise<void> => {
    if (busyRef.current) return
    busyRef.current = true
    setPhase('installing'); setError('')
    try {
      const r = pending.kind === 'url' ? await api.installPluginUrl(pending.url, pending.sha256) : await api.installPluginZip(pending.path)
      if (!alive.current) return
      if (!r) { setPhase('error'); setError('The plugin file couldn’t be opened.'); return }
      if (r.installed.status !== 'running') {
        setPhase('error')
        setError(`${r.installed.name} was installed but couldn’t start${r.installed.error ? `: ${r.installed.error}` : '.'}`)
        return
      }
      props.onInstalled(r.installed, r.plugins)
    } catch (e) {
      if (alive.current) { setPhase('error'); setError(message(e)) }
    } finally {
      busyRef.current = false
    }
  }

  const start = async (): Promise<void> => {
    if (busy || busyRef.current) return
    busyRef.current = true
    setPhase('checking'); setError('')
    try {
      const state = await api.accessState()
      if (!alive.current) return
      if (state.settingsUntil > Date.now()) { busyRef.current = false; void install(); return }
      setPin(''); setPinError(''); setPhase('pin')
    } catch (e) { if (alive.current) { setPhase('error'); setError(message(e)) } }
    finally { busyRef.current = false }
  }

  const verify = async (): Promise<void> => {
    if (!/^[0-9]{6}$/.test(pin) || busy || busyRef.current) return
    busyRef.current = true
    const value = pin
    setPin(''); setPinError(''); setPhase('checking')
    try {
      await api.verifySettings(value)
      if (alive.current) { busyRef.current = false; void install(); return }
    } catch (e) {
      if (alive.current) { setPhase('pin'); setPinError(message(e)) }
    } finally {
      busyRef.current = false
    }
  }

  return (
    <div className="backdrop plugin-prompt-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && phase === 'confirm') cancel() }}>
      <div ref={dialogRef} className="dialog glass plugin-prompt" role="dialog" aria-modal="true" aria-labelledby="plugin-prompt-title">
        <div className="plugin-prompt-head">
          <span className="plugin-prompt-icon" aria-hidden="true"><Icon name="plug" size={22} /></span>
          <div className="plugin-prompt-titles">
            <span className="plugin-prompt-kicker">{phase === 'pin' ? 'Confirm with your PIN' : 'Install a plugin'}</span>
            <h4 id="plugin-prompt-title">{phase === 'pin' ? 'Enter your settings PIN' : phase === 'installing' ? 'Installing plugin…' : 'Install this plugin?'}</h4>
          </div>
        </div>

        <div className="plugin-prompt-source">
          <span className="plugin-prompt-source-icon" aria-hidden="true"><Icon name={pending.kind === 'url' ? 'link' : 'zip'} size={17} /></span>
          <div className="plugin-prompt-source-text">
            {pending.kind === 'url' ? <>
              <span className="plugin-prompt-host"><Icon name="lock" size={12} /> {pending.host}</span>
              <span className="plugin-prompt-file">{filename}</span>
              <span className="plugin-prompt-url mono" title={pending.url}>{pending.url}</span>
            </> : <>
              <span className="plugin-prompt-host">{filename}</span>
              <span className="plugin-prompt-url mono" title={pending.path}>{pending.path}</span>
            </>}
          </div>
        </div>

        {phase !== 'pin' && <div className="plugin-prompt-notice">
          <Icon name="alert" size={15} />
          <div>
            <b>Third-party community plugin — not affiliated with ArgusView.</b>
            <span>Only install plugins from people you trust. Plugins run in their own isolated process, and any sign-in you give them stays encrypted on this PC.</span>
          </div>
        </div>}

        {phase === 'pin' && <div className="plugin-prompt-pin">
          <div className={`status${pinError ? ' error' : ''}`} role={pinError ? 'alert' : 'status'}>{pinError || 'Installing plugins changes your camera sources, so ArgusView asks for your PIN first.'}</div>
          <Keypad value={pin} max={6} onChange={v => { setPin(v); setPinError('') }} onSubmit={() => void verify()} label="Security PIN" />
        </div>}

        {busy && <Progress />}
        {phase === 'error' && error && <div className="probe-banner fail" role="alert">
          <span className="probe-icon" aria-hidden="true">!</span>
          <div className="probe-body"><div className="probe-title">Couldn’t install this plugin</div><div className="probe-detail">{error}</div></div>
        </div>}

        <div className="actions">
          {phase === 'pin'
            ? <>
              <Button onClick={() => { setPhase('confirm'); setPin(''); setPinError('') }}>Back</Button>
              <Button primary disabled={!/^[0-9]{6}$/.test(pin)} onClick={() => void verify()}>Continue &amp; install</Button>
            </>
            : <>
              <Button disabled={busy} onClick={cancel} autoFocus={phase === 'error'}>Cancel</Button>
              <Button primary disabled={busy} autoFocus={phase === 'confirm'} onClick={() => void start()}>
                {phase === 'installing' ? 'Installing…' : phase === 'checking' ? 'Checking…' : phase === 'error' ? 'Try again' : <><Icon name="download" size={15} /> Install &amp; Sign In</>}
              </Button>
            </>}
        </div>
      </div>
    </div>
  )
}

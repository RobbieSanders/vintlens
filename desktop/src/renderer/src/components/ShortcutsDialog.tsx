// Keyboard shortcuts cheat sheet — opened with `?` or from Quick controls.
import { Fragment } from 'react'
import { Button, Dialog } from './ui'
import { Icon, type IconName } from './Icon'

/** Window event any component can fire to open the cheat sheet (App owns the dialog). */
export const SHORTCUTS_EVENT = 'argusview:shortcuts'
export const openShortcuts = (): void => { window.dispatchEvent(new CustomEvent(SHORTCUTS_EVENT)) }

/** Each entry: alternative key combos (joined by "/") and what they do. */
type Shortcut = { keys: string[]; label: string }
const GROUPS: { title: string; icon: IconName; items: Shortcut[] }[] = [
  {
    title: 'Live camera view',
    icon: 'camera',
    items: [
      { keys: ['F', 'F11'], label: 'Full screen' },
      { keys: ['H'], label: 'Toggle HD / SD' },
      { keys: ['M'], label: 'Mute / unmute audio' },
      { keys: ['D'], label: 'Toggle instant rewind' },
      { keys: ['S'], label: 'Save snapshot' },
      { keys: ['P'], label: 'Pop out window' },
      { keys: ['←', '→'], label: 'Previous / next camera' },
      { keys: ['+', '−', '0'], label: 'Zoom in / out / reset' },
      { keys: ['Esc'], label: 'Back / exit full screen' }
    ]
  },
  {
    title: 'Rewind & recorded playback',
    icon: 'rewind',
    items: [
      { keys: ['Space', 'K'], label: 'Play / pause' },
      { keys: ['J', '←'], label: 'Back 10 seconds' },
      { keys: ['L', '→'], label: 'Forward 10 seconds' },
      { keys: ['[', ']'], label: 'Newer / older event' }
    ]
  },
  {
    title: 'Activity & general',
    icon: 'activity',
    items: [
      { keys: ['↑', '↓'], label: 'Move selection' },
      { keys: ['Enter'], label: 'Play / open' },
      { keys: ['?'], label: 'Show keyboard shortcuts' }
    ]
  }
]

export function KeyboardShortcutsDialog(props: { onClose: () => void }): React.JSX.Element {
  return (
    <Dialog title="Keyboard shortcuts" wide onClose={props.onClose} actions={<Button primary autoFocus onClick={props.onClose}>Got it</Button>}>
      <div className="shortcuts">
        {GROUPS.map(g => (
          <section key={g.title} className="shortcuts-group" aria-label={g.title}>
            <div className="shortcuts-head"><Icon name={g.icon} size={14} />{g.title}</div>
            <dl className="shortcuts-list">
              {g.items.map(s => (
                <div key={s.label} className="shortcuts-row">
                  <dt className="shortcuts-keys">
                    {s.keys.map((k, i) => (
                      <Fragment key={k}>
                        {i > 0 && <span className="shortcuts-or" aria-hidden="true">/</span>}
                        <kbd className={k.length > 1 && !/^[←→↑↓]$/.test(k) ? 'wide' : undefined}>{k}</kbd>
                      </Fragment>
                    ))}
                  </dt>
                  <dd className="shortcuts-label">{s.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <div className="shortcuts-foot"><Icon name="info" size={13} />Shortcuts are paused while you’re typing in a field. Press <kbd>?</kbd> any time to see this list.</div>
    </Dialog>
  )
}

import { Button, Hint } from '../../components/ui'
import { num, str, useApp } from '../../state'
import { SettingRow, SettingsCard, type Kit } from './kit'

const MODES = ['convenience', 'balanced', 'strict']
const MODE_LABELS = ['Only for Settings', 'Remember me for a while', 'Every time']

export function SecuritySettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const mode = str(kit.s, 'mode', 'balanced'), hours = num(kit.s, 'hours', 168)
  const hoursLabel = hours >= 24 && hours % 24 === 0 ? `${hours / 24} ${hours === 24 ? 'day' : 'days'}` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  const modeLabel = MODE_LABELS[MODES.indexOf(mode)] ?? MODE_LABELS[1]
  return <>
    <SettingsCard icon="key" title="Your PIN" description="Your PIN keeps other people who use this computer from seeing your cameras.">
      <SettingRow title="Ask for my PIN" subtitle={mode === 'strict' ? 'Every time you open ArgusView.' : mode === 'convenience' ? 'Cameras open without a PIN; Settings still need it.' : `Once every ${hoursLabel}.`} value={modeLabel}
        onClick={() => kit.ask({
          title: 'When should ArgusView ask for your PIN?',
          options: MODE_LABELS,
          details: [
            'Open your cameras without a PIN. Settings are still protected.',
            'Enter your PIN once, and ArgusView remembers it for a while. Recommended.',
            'Most private. Asks each time you open ArgusView.'
          ],
          selected: modeLabel,
          apply: (_v, i) => kit.set('security', 'mode', MODES[i])
        })} />
      {mode === 'balanced' && (
        <SettingRow title="Remember my PIN for" value={hoursLabel}
          onClick={() => {
            const values = [1, 12, 24, 168, 720], labels = ['1 hour', '12 hours', '1 day', '7 days', '30 days']
            kit.ask({ title: 'How long should ArgusView remember your PIN?', options: labels, selected: labels[values.indexOf(hours)], apply: (_v, i) => kit.set('security', 'hours', values[i]) })
          }} />
      )}
      {kit.toggleSecurity('Open alerts without a PIN', 'notification', true, 'Lets you view a camera straight from an alert popup.')}
      {kit.toggleSecurity('Ask again after the computer locks or sleeps', 'sleep', false)}
      {kit.toggle('Ask again after 5 minutes of no activity', 'idleLock', false)}
      {mode === 'strict' && <Hint>Some options are fixed while PIN is set to “Every time”.</Hint>}
    </SettingsCard>
    <SettingsCard icon="eyeOff" title="Privacy">
      {kit.toggleSecurity('Hide cameras from screenshots & screen sharing', 'contentProtection', true, 'Your cameras appear black in screenshots, recordings and video calls.')}
    </SettingsCard>
    <SettingsCard icon="lock" title="Quick actions">
      <div className="action-row">
        <Button onClick={() => app.go({ name: 'changePin', old: null, next: null, message: '' })}>Change PIN</Button>
        <Button onClick={() => app.lock('Camera access locked.')}>Lock now</Button>
      </div>
    </SettingsCard>
  </>
}

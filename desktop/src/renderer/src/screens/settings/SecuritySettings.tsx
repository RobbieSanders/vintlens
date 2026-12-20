import { Button, Hint, Section } from '../../components/ui'
import { num, str, useApp } from '../../state'
import { SettingRow, SettingsCard, type Kit } from './kit'

export function SecuritySettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const mode = str(kit.s, 'mode', 'balanced'), hours = num(kit.s, 'hours', 168)
  const hoursLabel = hours >= 24 && hours % 24 === 0 ? `${hours / 24} ${hours === 24 ? 'day' : 'days'}` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  const modeLabel = mode === 'strict' ? 'Strict' : mode === 'convenience' ? 'Convenience' : 'Balanced'
  return <>
    <SettingsCard>
      <Section>PIN prompt</Section>
      <SettingRow title="When to ask for your PIN" subtitle={mode === 'strict' ? 'Ask for PIN every time you open VintLens.' : mode === 'convenience' ? 'No PIN required for live cameras; PIN still protects Settings.' : `Remember your PIN for ${hoursLabel}.`} value={modeLabel}
        onClick={() => {
          const modes = ['convenience', 'balanced', 'strict'], labels = ['Never for live cameras (Convenience)', 'Remember my PIN (Balanced)', 'Every time I open the app (Strict)']
          kit.ask({ title: 'When should we ask for your PIN?', options: labels, selected: labels[modes.indexOf(mode)], apply: (_v, i) => kit.set('security', 'mode', modes[i]) })
        }} />
      {mode === 'balanced' && (
        <SettingRow title="Remember PIN duration" subtitle="How long before VintLens asks for your PIN again." value={hoursLabel}
          onClick={() => {
            const values = [1, 12, 24, 168, 720], labels = ['1 hour', '12 hours', '24 hours', '7 days', '30 days']
            kit.ask({ title: 'How long should we remember your PIN?', options: labels, selected: labels[values.indexOf(hours)], apply: (_v, i) => kit.set('security', 'hours', values[i]) })
          }} />
      )}
      {kit.toggleSecurity('View camera alerts without entering PIN', 'notification', true)}
      {kit.toggleSecurity('Ask for PIN after Windows locks or sleeps', 'sleep', false)}
      {kit.toggle('Ask for PIN after 5 minutes of inactivity', 'idleLock', false)}
      {kit.toggleSecurity('Block screenshots and screen sharing', 'contentProtection', true)}
      <Hint>Your PIN is always required to open protected settings.</Hint>
    </SettingsCard>
    <SettingsCard>
      <Section>Actions</Section>
      <div className="toolbar">
        <Button onClick={() => app.go({ name: 'changePin', old: null, next: null, message: '' })}>Change security PIN</Button>
        <Button onClick={() => app.lock('Camera access locked.')}>Lock now</Button>
      </div>
    </SettingsCard>
  </>
}

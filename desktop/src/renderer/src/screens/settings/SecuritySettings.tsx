import { Button, Hint } from '../../components/ui'
import { num, str, useApp } from '../../state'
import type { Kit } from './kit'

export function SecuritySettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const mode = str(kit.s, 'mode', 'balanced'), hours = num(kit.s, 'hours', 168)
  const hoursLabel = hours >= 24 && hours % 24 === 0 ? `${hours / 24} ${hours === 24 ? 'day' : 'days'}` : `${hours} ${hours === 1 ? 'hour' : 'hours'}`
  return <>
    <div className="summary">{mode === 'strict' ? 'Ask for PIN every time' : mode === 'convenience' ? 'No PIN for live cameras' : `Remember my PIN for ${hoursLabel}`}</div>
    <Button className="block" onClick={() => {
      const modes = ['convenience', 'balanced', 'strict'], labels = ['Never for live cameras (Convenience)', 'Remember my PIN (Balanced)', 'Every time I open the app (Strict)']
      kit.ask({ title: 'When should we ask for your PIN?', options: labels, selected: labels[modes.indexOf(mode)], apply: (_v, i) => kit.set('security', 'mode', modes[i]) })
    }}>When should we ask for your PIN?</Button>
    {mode === 'balanced' && <Button className="block" onClick={() => {
      const values = [1, 12, 24, 168, 720], labels = ['1 hour', '12 hours', '24 hours', '7 days', '30 days']
      kit.ask({ title: 'How long should we remember your PIN?', options: labels, selected: labels[values.indexOf(hours)], apply: (_v, i) => kit.set('security', 'hours', values[i]) })
    }}>Remember my PIN for: {hoursLabel}</Button>}
    <Hint>Your PIN is still needed for protected settings. Lock now makes the app ask again immediately.</Hint>
    {kit.toggleSecurity('View camera alerts without entering PIN', 'notification', true)}
    {kit.toggleSecurity('Ask for PIN after this computer locks or sleeps', 'sleep', false)}
    {kit.toggle('Ask for PIN after 5 minutes of inactivity', 'idleLock', false)}
    <Button className="block" onClick={() => app.go({ name: 'changePin', old: null, next: null, message: '' })}>Change security PIN</Button>
    <Button className="block" onClick={() => app.lock('Camera access locked.')}>Lock now</Button>
  </>
}

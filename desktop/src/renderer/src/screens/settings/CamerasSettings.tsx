import { Hint, Section, Toggle } from '../../components/ui'
import { bool, num, useApp } from '../../state'
import { SettingRow, SettingsCard, type Kit } from './kit'

export function CamerasSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const layout = num(app.prefs.layout, 'layout', 0)
  const layoutLabel = layout === 0 ? 'Auto' : layout === 1 ? 'Focus (1)' : layout === 6 ? 'Six (6)' : layout === 9 ? 'Large (9)' : 'Quad (4)'
  return <>
    <SettingsCard>
      <Section>Dashboard & discovery</Section>
      <SettingRow title="Organize cameras & layout" subtitle="Choose Focus, Quad or Large grid, favorite, hide or reorder cameras." value={layoutLabel}
        onClick={() => app.go({ name: 'manage', from: 'settings' })} />
      <SettingRow title="Refresh camera list" subtitle="Check your Vivint account for newly added or renamed cameras." value={`${app.allCameras.length} found`}
        onClick={() => app.go({ name: 'refresh', from: 'settings' })} />
    </SettingsCard>
    <SettingsCard>
      <Section>Activity feed</Section>
      <Toggle label="Show event thumbnails in Activity" checked={bool(kit.a, 'activityThumbnails', true)} onChange={v => kit.set('alerts', 'activityThumbnails', v)} />
      <Hint>Single-camera SD/HD choices are remembered per camera. SD is the default for fast dashboard loading.</Hint>
    </SettingsCard>
  </>
}

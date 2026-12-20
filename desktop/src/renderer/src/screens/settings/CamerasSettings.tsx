import { Button, Hint, Section, Toggle } from '../../components/ui'
import { bool, num, orderCameras, useApp } from '../../state'
import { LayoutCard } from '../Cameras'
import { SettingRow, SettingsCard, type Kit } from './kit'

export function CamerasSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const layout = num(app.prefs.layout, 'layout', 0)
  const ordered = orderCameras(app.allCameras, app.prefs.layout)
  const shownCount = app.cameras.length
  const setLayout = (value: number): void => { void app.setPref('layout', 'layout', value); app.setGridPage(0) }
  return <>
    <SettingsCard>
      <Section>Dashboard grid</Section>
      <div className="layout-cards">
        <LayoutCard count={0} activeCount={shownCount} title="Auto" desc={shownCount <= 1 ? 'Fits 1 camera' : `Fits all ${Math.min(9, shownCount)}`} selected={layout === 0} onClick={() => setLayout(0)} />
        <LayoutCard count={5} title="Spotlight" desc="1 big + side strip" selected={layout === 5} onClick={() => setLayout(5)} />
        <LayoutCard count={1} title="Focus (1)" desc="1 per page" selected={layout === 1} onClick={() => setLayout(1)} />
        <LayoutCard count={4} title="Quad (4)" desc="2×2 grid" selected={layout === 4} onClick={() => setLayout(4)} />
        <LayoutCard count={6} title="Six (6)" desc="3×2 grid" selected={layout === 6} onClick={() => setLayout(6)} />
        <LayoutCard count={9} title="Large (9)" desc="3×3 grid" selected={layout === 9} onClick={() => setLayout(9)} />
      </div>
      <Hint>Grids adapt automatically with no empty placeholder tiles (2 cameras show side-by-side, 5–6 show 3×2).</Hint>
    </SettingsCard>
    <SettingsCard>
      <Section>Discovery & Activity</Section>
      <SettingRow title="Refresh camera list" subtitle="Check your Vivint account for newly added or renamed cameras." value={`${app.allCameras.length} found`}
        onClick={() => app.go({ name: 'refresh', from: 'settings' })} />
      <Toggle label="Show event thumbnails in Activity" checked={bool(kit.a, 'activityThumbnails', true)} onChange={v => kit.set('alerts', 'activityThumbnails', v)} />
      <Hint>Thumbnails are cached locally for faster loading and automatically deleted once their events expire from Vivint history.</Hint>
    </SettingsCard>
    <SettingsCard>
      <Section>Your cameras ({ordered.length})</Section>
      {ordered.map(camera => {
        const favorite = bool(app.prefs.layout, 'favorite:' + camera.key, false)
        const hidden = bool(app.prefs.layout, 'hidden:' + camera.key, false)
        const hd = camera.qualities.includes('HD')
        return (
          <div key={camera.key} className={`manage-row${hidden ? ' muted-row' : ''}`}>
            <div className="manage-info">
              <div className="manage-name">{camera.name}</div>
              <div className="manage-meta">{hd ? 'HD + SD' : 'SD only'}{favorite ? ' · Favorite' : ''}{hidden ? ' · Hidden' : ''}</div>
            </div>
            <div className="manage-actions">
              <Button className="small" onClick={() => void app.setPref('layout', 'favorite:' + camera.key, !favorite)}>{favorite ? '★' : '☆'}</Button>
              <Button className="small" onClick={() => void app.setPref('layout', 'hidden:' + camera.key, !hidden)}>{hidden ? 'Show' : 'Hide'}</Button>
            </div>
          </div>
        )
      })}
      <div className="action-row">
        <Button onClick={() => app.go({ name: 'manage', from: 'settings' })}>Reorder cameras…</Button>
      </div>
    </SettingsCard>
  </>
}

import { Button, Hint, SourceTag, Toggle } from '../../components/ui'
import { Icon } from '../../components/Icon'
import { bool, hasMultipleSources, num, orderCameras, useApp } from '../../state'
import { LayoutCard } from '../Cameras'
import { SettingRow, SettingsCard, type Kit } from './kit'

export function CamerasSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  const layout = num(app.prefs.layout, 'layout', 0)
  const ordered = orderCameras(app.allCameras, app.prefs.layout)
  const shownCount = app.cameras.length
  const multiSource = hasMultipleSources(app)
  const setLayout = (value: number): void => { void app.setPref('layout', 'layout', value); app.setGridPage(0) }
  return <>
    <SettingsCard icon="layout" title="Dashboard layout" description="How your cameras are arranged on the main screen.">
      <div className="layout-cards">
        <LayoutCard count={0} activeCount={shownCount} title="Automatic" desc={shownCount <= 1 ? 'Fits 1 camera' : `Fits all ${Math.min(9, shownCount)}`} selected={layout === 0} onClick={() => setLayout(0)} />
        <LayoutCard count={5} title="Spotlight" desc="1 big + small ones" selected={layout === 5} onClick={() => setLayout(5)} />
        <LayoutCard count={1} title="One at a time" desc="1 per page" selected={layout === 1} onClick={() => setLayout(1)} />
        <LayoutCard count={4} title="Four" desc="2 × 2" selected={layout === 4} onClick={() => setLayout(4)} />
        <LayoutCard count={6} title="Six" desc="3 × 2" selected={layout === 6} onClick={() => setLayout(6)} />
        <LayoutCard count={9} title="Nine" desc="3 × 3" selected={layout === 9} onClick={() => setLayout(9)} />
      </div>
      <Hint>Automatic picks the best fit for however many cameras you have, with no empty spaces.</Hint>
    </SettingsCard>
    <SettingsCard icon="camera" title={`Your cameras (${ordered.length})`} description="Star your favorites, or hide cameras you don’t want on the dashboard.">
      {ordered.map(camera => {
        const favorite = bool(app.prefs.layout, 'favorite:' + camera.key, false)
        const hidden = bool(app.prefs.layout, 'hidden:' + camera.key, false)
        const hd = camera.qualities.includes('HD')
        return (
          <div key={camera.key} className={`manage-row${hidden ? ' muted-row' : ''}`}>
            <div className="manage-info">
              <div className="manage-name">{camera.name}</div>
              <div className="manage-meta">{multiSource && <SourceTag name={camera.sourceName} providerId={camera.providerId} />}{hd ? 'HD video' : 'Standard video'}{favorite ? ' · Favorite' : ''}{hidden ? ' · Hidden from dashboard' : ''}</div>
            </div>
            <div className="manage-actions">
              <Button className="small" title={favorite ? 'Remove from favorites' : 'Add to favorites'} onClick={() => void app.setPref('layout', 'favorite:' + camera.key, !favorite)}><Icon name="star" size={14} className={favorite ? 'tile-fav' : undefined} /></Button>
              <Button className="small" onClick={() => void app.setPref('layout', 'hidden:' + camera.key, !hidden)}>{hidden ? 'Show' : 'Hide'}</Button>
            </div>
          </div>
        )
      })}
      <div className="action-row">
        <Button onClick={() => app.go({ name: 'manage', from: 'settings' })}>Change order…</Button>
      </div>
    </SettingsCard>
    <SettingsCard icon="activity" title="Camera list & Activity">
      <SettingRow title="Look for new cameras" subtitle="Checks your camera sources for cameras you’ve added or renamed." value={`${app.allCameras.length} found`}
        onClick={() => app.go({ name: 'refresh', from: 'settings' })} />
      <Toggle label="Show pictures in Activity" description="Small previews next to each event. Stored on this computer and cleaned up automatically."
        checked={bool(kit.a, 'activityThumbnails', true)} onChange={v => kit.set('alerts', 'activityThumbnails', v)} />
    </SettingsCard>
  </>
}

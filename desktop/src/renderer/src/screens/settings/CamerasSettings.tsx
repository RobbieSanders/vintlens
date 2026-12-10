import { Button, Hint } from '../../components/ui'
import { useApp } from '../../state'
import type { Kit } from './kit'

export function CamerasSettings({ kit }: { kit: Kit }): React.JSX.Element {
  const app = useApp()
  return <>
    <Button className="block" onClick={() => app.go({ name: 'refresh', from: 'settings' })}>Refresh cameras ({app.allCameras.length} found)</Button>
    <Button className="block" onClick={() => app.go({ name: 'manage', from: 'settings' })}>Organize cameras / layout</Button>
    {kit.toggle('Activity event thumbnails', 'activityThumbnails', true)}
    <Hint>Single-camera quality choices are remembered. SD is the default.</Hint>
  </>
}

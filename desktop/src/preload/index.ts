import { contextBridge, ipcRenderer } from 'electron'

const INVOKE = new Set([
  'access:entry', 'access:setup-pin', 'access:unlock', 'access:verify-settings', 'access:change-pin',
  'access:lock', 'access:sign-out', 'access:state', 'access:regrant', 'app:hide', 'app:shown', 'app:version',
  'sources:list', 'sources:vivint-login', 'sources:vivint-verify', 'sources:vivint-renew-login', 'sources:vivint-renew-verify', 'sources:cancel-auth', 'sources:remove',
  'sources:rtsp-test', 'sources:rtsp-add', 'sources:onvif-discover', 'sources:onvif-inspect', 'sources:onvif-add',
  'sources:plugin-connect', 'sources:plugin-verify', 'sources:bridge-inspect', 'sources:bridge-add',
  'plugins:list', 'plugins:install-zip', 'plugins:install-folder', 'plugins:install-url', 'plugins:uninstall',
  'cameras:refresh', 'stream:open', 'stream:close', 'stream:error', 'stream:webrtc-offer', 'stream:webrtc-close', 'stream:snapshot', 'dvr:start', 'dvr:status', 'dvr:stop',
  'history:overview', 'history:thumbnails', 'history:stream', 'history:download', 'history:save-clip', 'history:stream-failed', 'history:stream-started', 'history:cancel',
  'media:remote-status', 'media:release', 'recordings:list', 'recordings:open-folder', 'recordings:play',
  'prefs:get', 'prefs:set', 'prefs:set-many', 'prefs:profile', 'prefs:preview-mode', 'prefs:duration', 'prefs:local-camera', 'prefs:local-camera-get', 'prefs:local-cameras-get', 'prefs:local-cameras-set', 'prefs:alert-cameras', 'prefs:set-alert-cameras',
  'alerts:test', 'alerts:test-result', 'alerts:dismiss', 'alerts:snooze', 'alerts:snooze-camera', 'alerts:dnd', 'alerts:test-webhook', 'motion:test', 'motion:sample', 'motion:grab-frame', 'motion:statuses', 'motion:hardware',
  'local-events:list', 'local-events:dir', 'local-events:choose-dir', 'local-events:reset-dir', 'local-events:snapshot', 'local-events:play', 'local-events:save-clip', 'local-events:delete', 'local-events:clear',
  'diag:snapshot', 'diag:alert-history', 'diag:report', 'diag:licenses', 'diag:put',
  'stream:prewarm', 'stream:timing', 'stream:is-open', 'stream:needs-conversion', 'stream:hd-unavailable', 'stream:clear-fixes', 'media:save-snapshot', 'dvr:save-clip', 'app:fullscreen', 'popout:open', 'popout:restore', 'popout:saved-count', 'popout:on-top', 'popout:camera',
  'diag:safe-report', 'update:status', 'update:check', 'update:download', 'update:install',
  'popup:live', 'popup:stream-failed', 'popup:recorded', 'popup:remote-status', 'popup:snapshot', 'popup:action', 'popup:diag'
])
const SEND = new Set(['access:screen', 'access:touch', 'popup:height'])
const EVENTS = new Set([
  'access:expired', 'access:suspended', 'access:resume', 'access:settings-expired', 'access:notification-entry', 'access:renew-prompt', 'window:visibility', 'alert:camera', 'toast', 'clip:status', 'cameras:updated', 'sources:updated', 'plugins:updated', 'update:status',
  'popup:payload', 'popup:stop-preview', 'popup:local-clip', 'popup:status'
])

const api = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    if (!INVOKE.has(channel)) return Promise.reject(new Error('Unknown channel'))
    return ipcRenderer.invoke(channel, ...args).catch((error: Error) => {
      // Electron prefixes remote errors; keep only the display-safe message.
      throw new Error(String(error?.message ?? '').replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    })
  },
  send(channel: string, ...args: unknown[]): void {
    if (SEND.has(channel)) ipcRenderer.send(channel, ...args)
  },
  on(channel: string, listener: (payload: unknown) => void): () => void {
    if (!EVENTS.has(channel)) return () => {}
    const wrapped = (_event: unknown, payload: unknown): void => listener(payload)
    ipcRenderer.on(channel, wrapped)
    return () => ipcRenderer.removeListener(channel, wrapped)
  }
}

contextBridge.exposeInMainWorld('vintlens', api)

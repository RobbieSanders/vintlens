// Development-only: renders the real UI against a mock bridge and captures screenshots.
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import react from '@vitejs/plugin-react'
import { build } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const out = join(root, 'out', 'ui-preview')
mkdirSync(out, { recursive: true })
await build({ configFile: false, logLevel: 'warn', root: join(root, 'test/ui'), base: './', plugins: [react()], build: { outDir: join(out, 'page'), emptyOutDir: true } })
const main = join(out, 'main.cjs')
writeFileSync(main, `
const { app, BrowserWindow } = require('electron')
const { writeFileSync } = require('fs')
const { join } = require('path')
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
const out = ${JSON.stringify(out)}
const steps = JSON.parse(process.env.UI_STEPS)
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1280, height: 800, show: true })
  win.webContents.on('console-message', e => { if (e.level === 'error' || e.level === 3) console.log('[renderer error]', e.message) })
  await win.loadFile(join(out, 'page', 'index.html'))
  const wait = ms => new Promise(r => setTimeout(r, ms))
  await wait(1500)
  for (const step of steps) {
    if (step.click) {
      const ok = await win.webContents.executeJavaScript('(() => { const t = ' + JSON.stringify(step.click) + '; const el = [...document.querySelectorAll("button, .option, [role=switch]")].find(b => b.textContent.trim().startsWith(t)); if (el) { el.click(); return true } return false })()')
      if (!ok) console.log('[ui] not found:', step.click)
      await wait(500)
    }
    if (step.shot) { writeFileSync(join(out, step.shot + '.png'), (await win.webContents.capturePage()).toPNG()); console.log('[ui] captured', step.shot) }
  }
  app.exit(0)
})
`)
const steps = [
  { shot: 'grid' },
  { click: 'Settings' }, { shot: 'settings-cameras' },
  { click: 'Playback' }, { shot: 'settings-playback' },
  { click: 'Check HD on all cameras again' }, { shot: 'toast' },
  { click: 'Notifications' }, { shot: 'settings-notifications' },
  { click: 'Set up notifications' }, { shot: 'setup-1' },
  { click: 'Next' }, { shot: 'setup-2' },
  { click: 'Next' }, { click: 'Next' }, { shot: 'setup-4' },
  { click: 'Turn on notifications' }, { shot: 'settings-notifications-on' },
  { click: 'Advanced settings' }, { shot: 'settings-notifications-advanced' },
  { click: 'Diagnostics' }, { shot: 'settings-diagnostics' },
  { click: 'Account' }, { shot: 'settings-account' },
  { click: 'Renew Vivint sign-in now' }, { shot: 'renew' }
]
const child = spawn(electron, [main], { stdio: 'inherit', env: { ...process.env, UI_STEPS: JSON.stringify(steps) } })
child.on('exit', code => process.exit(code ?? 1))

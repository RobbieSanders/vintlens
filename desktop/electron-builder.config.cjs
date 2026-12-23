// electron-builder configuration for ArgusView Windows desktop.
// - Trimmed LGPL FFmpeg: if resources/ffmpeg/ffmpeg.exe exists (built by the CI "ffmpeg" job),
//   it is shipped instead of the larger GPL ffmpeg-static binary.
// - Code signing: automatic when CSC_LINK / CSC_KEY_PASSWORD are set (e.g. GitHub secrets).
// - Auto-update: enabled when ARGUSVIEW_UPDATE_REPO or VINTLENS_UPDATE_REPO=owner/repo is set.
const { existsSync } = require('node:fs')
const { join } = require('node:path')

const trimmedFfmpeg = existsSync(join(__dirname, 'resources', 'ffmpeg', 'ffmpeg.exe'))
const updateRepo = process.env.ARGUSVIEW_UPDATE_REPO || process.env.VINTLENS_UPDATE_REPO || ''
const [owner, repo] = updateRepo.split('/')

module.exports = {
  appId: 'com.gathin.argusview',
  productName: 'ArgusView',
  copyright: 'Independent, unofficial community project by @1TickRob',
  directories: { output: 'dist', buildResources: 'resources' },
  protocols: [
    {
      name: 'ArgusView Plugin Link',
      schemes: ['argusview']
    }
  ],
  fileAssociations: [
    {
      ext: 'avplugin',
      name: 'ArgusView Camera Plugin',
      description: 'ArgusView Camera Connector Plugin Package',
      role: 'Editor'
    }
  ],
  files: [
    'out/**',
    '!out/smoke-*/**',
    '!out/tools/**',
    '!out/ui-preview/**',
    '!out/relay-debug.cjs',
    'package.json',
    '!**/*.map',
    // Windows x64 only: drop ONNX Runtime binaries for other platforms (~230 MB).
    '!node_modules/onnxruntime-node/bin/napi-v*/darwin/**',
    '!node_modules/onnxruntime-node/bin/napi-v*/linux/**',
    '!node_modules/onnxruntime-node/bin/napi-v*/win32/arm64/**',
    ...(trimmedFfmpeg ? ['!node_modules/ffmpeg-static/ffmpeg.exe'] : [])
  ],
  asarUnpack: ['node_modules/ffmpeg-static/**', 'node_modules/onnxruntime-node/**'],
  extraResources: [
    { from: 'resources/models', to: 'models', filter: ['*.onnx'] },
    { from: 'resources/licenses', to: 'licenses' },
    { from: 'resources', to: '.', filter: ['icon.png', 'tray.png'] },
    ...(trimmedFfmpeg ? [{ from: 'resources/ffmpeg', to: 'ffmpeg', filter: ['ffmpeg.exe', '*.txt', '*.md'] }] : [])
  ],
  win: {
    icon: 'resources/icon.ico',
    target: [{ target: 'nsis', arch: ['x64'] }],
    executableName: 'ArgusView',
    artifactName: 'ArgusView-Setup-${version}.${ext}'
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    shortcutName: 'ArgusView',
    deleteAppDataOnUninstall: false
  },
  publish: owner && repo ? [{ provider: 'github', owner, repo, releaseType: 'release' }] : null,
  npmRebuild: false
}

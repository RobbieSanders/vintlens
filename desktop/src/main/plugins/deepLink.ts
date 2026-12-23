// Parser for 1-click `argusview://install-plugin?url=...` deep links and `.avplugin` file associations.
// Never triggers installation on its own — only produces a validated PendingPluginInstall for UI confirmation.
import { validatePublicHttpsUrl } from './manager'
import type { PendingPluginInstall } from '../../shared/types'

const SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\//i
const AVPLUGIN_EXT_RE = /\.avplugin$/i

function fileBaseName(filePath: string): string {
  const parts = filePath.split(/[\\/]+/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

function sanitizeFilename(text: string): string {
  return text.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 128)
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/**
 * Parses a single CLI argument, OS `open-url` string, or `open-file` path into a validated
 * `PendingPluginInstall`, or returns `null` if the argument is not a supported plugin install intent.
 */
export function parsePluginIntent(raw: string): PendingPluginInstall | null {
  if (typeof raw !== 'string') return null
  const clean = raw.trim().replace(/^"(.*)"$/, '$1').trim()
  if (!clean || clean.length > 2048 || clean.startsWith('-')) return null

  if (/^argusview:\/\//i.test(clean)) {
    let deep: URL
    try {
      deep = new URL(clean)
    } catch {
      return null
    }
    const action = (deep.hostname || deep.pathname.replace(/^\/+/, '')).replace(/\/+$/, '').toLowerCase()
    if (action !== 'install-plugin') return null
    const targetRaw = deep.searchParams.get('url')?.trim() ?? ''
    if (!targetRaw) return null
    let target: URL
    try {
      target = validatePublicHttpsUrl(targetRaw)
    } catch {
      return null
    }
    const rawName = fileBaseName(target.pathname)
    const filename = sanitizeFilename(rawName ? safeDecode(rawName) : '') || target.hostname
    const shaRaw = deep.searchParams.get('sha256')?.trim().toLowerCase() ?? ''
    if (shaRaw && !/^[a-f0-9]{64}$/.test(shaRaw)) return null
    return {
      kind: 'url',
      url: target.toString(),
      host: target.hostname,
      filename,
      ...(shaRaw ? { sha256: shaRaw } : {})
    }
  }

  // Never mistake another URL scheme (e.g. http:// or file://) or a Windows UNC share (\\host\share) for a local .avplugin path.
  if (SCHEME_RE.test(clean) || /^\\\\|^\/\//.test(clean)) return null
  if (!AVPLUGIN_EXT_RE.test(clean)) return null

  const filename = sanitizeFilename(fileBaseName(clean))
  if (!filename || filename.toLowerCase() === '.avplugin') return null
  return {
    kind: 'file',
    path: clean,
    filename
  }
}

/** Scans a process `argv` list (skipping `argv[0]`, the executable) for the first valid plugin install intent. */
export function extractPluginIntentFromArgv(argv: readonly string[]): PendingPluginInstall | null {
  for (let i = 1; i < argv.length; i++) {
    const intent = parsePluginIntent(argv[i])
    if (intent) return intent
  }
  return null
}

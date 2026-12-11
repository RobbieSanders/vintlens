import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Every IPC channel the renderer calls must be allowed by the preload script, and every handler
// registered in the main process should be reachable; otherwise calls fail silently.
const root = join(__dirname, '..')
const preload = readFileSync(join(root, 'src/preload/index.ts'), 'utf8')
const allowed = (name: string): Set<string> => {
  const block = new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\)`).exec(preload)?.[1] ?? ''
  return new Set([...block.matchAll(/'([^']+)'/g)].map(m => m[1]))
}

describe('preload channel allowlist', () => {
  it('allows every channel the renderer invokes', () => {
    const api = readFileSync(join(root, 'src/renderer/src/api.ts'), 'utf8')
    const used = [...api.matchAll(/call<[^>]*>\('([^']+)'/g)].map(m => m[1])
    expect(used.length).toBeGreaterThan(30)
    const invoke = allowed('INVOKE')
    expect(used.filter(c => !invoke.has(c))).toEqual([])
  })
  it('allows every event the renderer listens to', () => {
    const files = ['src/renderer/src/App.tsx', 'src/renderer/src/popup.tsx'].map(f => readFileSync(join(root, f), 'utf8')).join('\n')
    const events = allowed('EVENTS')
    const used = [...files.matchAll(/api\.on\('([^']+)'/g)].map(m => m[1])
    expect(used.filter(c => !events.has(c))).toEqual([])
  })
})

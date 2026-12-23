// Small JSON key/value stores replacing Android SharedPreferences. Writes are debounced
// and atomic (temp file + rename); commit() writes synchronously.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { PrefValue } from '../shared/types'
import { RENAMED_ALERT_KEYS, RENAMED_PREFIXES, RENAMED_SECURITY_KEYS } from '../shared/prefKeys'

type Listener = (key: string) => void

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const emptyMap = (): Record<string, PrefValue> => Object.create(null) as Record<string, PrefValue>

export class Store {
  private data: Record<string, PrefValue> = emptyMap()
  private timer: NodeJS.Timeout | null = null
  private commitRetries = 0
  private listeners = new Set<Listener>()

  constructor(private readonly file: string, private readonly delayMs = 250) {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const clean = emptyMap()
        for (const [k, v] of Object.entries(parsed)) {
          if (!FORBIDDEN_KEYS.has(k) && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')) {
            clean[k] = v
          }
        }
        this.data = clean
      }
    } catch {
      this.data = emptyMap()
    }
  }

  has(key: string): boolean { return !FORBIDDEN_KEYS.has(key) && Object.prototype.hasOwnProperty.call(this.data, key) }
  bool(key: string, fallback: boolean): boolean { if (FORBIDDEN_KEYS.has(key)) return fallback; const v = this.data[key]; return typeof v === 'boolean' ? v : fallback }
  num(key: string, fallback: number): number { if (FORBIDDEN_KEYS.has(key)) return fallback; const v = this.data[key]; return typeof v === 'number' && Number.isFinite(v) ? v : fallback }
  str(key: string, fallback: string): string { if (FORBIDDEN_KEYS.has(key)) return fallback; const v = this.data[key]; return typeof v === 'string' ? v : fallback }
  raw(key: string): PrefValue | undefined { return FORBIDDEN_KEYS.has(key) ? undefined : this.data[key] }
  all(): Record<string, PrefValue> { return { ...this.data } }
  keys(): string[] { return Object.keys(this.data) }

  set(key: string, value: PrefValue): this {
    if (FORBIDDEN_KEYS.has(key)) return this
    if (this.data[key] === value) return this
    this.data[key] = value
    this.schedule()
    this.emit(key)
    return this
  }

  setMany(values: Record<string, PrefValue>): this {
    const changed: string[] = []
    for (const [key, value] of Object.entries(values)) {
      if (FORBIDDEN_KEYS.has(key)) continue
      if (this.data[key] !== value) { this.data[key] = value; changed.push(key) }
    }
    if (changed.length) { this.schedule(); changed.forEach(k => this.emit(k)) }
    return this
  }

  increment(key: string, by = 1): this { return this.set(key, this.num(key, 0) + by) }

  remove(key: string): this {
    if (!this.has(key)) return this
    delete this.data[key]
    this.schedule()
    this.emit(key)
    return this
  }

  clear(): void {
    this.data = emptyMap()
    this.commit()
    this.emit('*')
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  commit(): boolean {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    let temp = ''
    try {
      mkdirSync(dirname(this.file), { recursive: true })
      temp = `${this.file}.${randomUUID().slice(0, 8)}.tmp`
      writeFileSync(temp, JSON.stringify(this.data))
      renameSync(temp, this.file)
      this.commitRetries = 0
      return true
    } catch {
      if (temp) { try { rmSync(temp, { force: true }) } catch { /* ignore */ } }
      // On Windows, brief antivirus/file-indexer locks can fail renameSync — retry with bounded backoff.
      if (this.commitRetries < 5 && !this.timer) {
        const delay = 200 * (1 << this.commitRetries)
        this.commitRetries++
        this.timer = setTimeout(() => { this.timer = null; this.commit() }, delay)
      }
      return false
    }
  }

  destroy(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    rmSync(this.file, { force: true })
    this.data = emptyMap()
  }

  private schedule(): void {
    this.commitRetries = 0
    if (this.timer) return
    this.timer = setTimeout(() => { this.timer = null; this.commit() }, this.delayMs)
  }

  private emit(key: string): void {
    for (const listener of this.listeners) {
      try { listener(key) } catch { /* listener errors must not break storage */ }
    }
  }
}

export interface Stores {
  alerts: Store
  security: Store
  layout: Store
  app: Store
  diagnostics: Store
  alertHistory: Store
}

/** Moves values from old keys to new keys once; existing new keys win. */
export function migrateKeys(store: Store, renamed: Record<string, string>, prefixes: Record<string, string> = {}): void {
  const moves: [string, string][] = Object.entries(renamed)
  for (const key of store.keys()) for (const [from, to] of Object.entries(prefixes)) if (key.startsWith(from)) moves.push([key, to + key.substring(from.length)])
  let changed = false
  for (const [from, to] of moves) {
    if (!store.has(from)) continue
    if (!store.has(to)) store.set(to, store.raw(from)!)
    store.remove(from)
    changed = true
  }
  if (changed) store.commit()
}

export function openStores(directory: string): Stores {
  const at = (name: string, delay?: number): Store => new Store(join(directory, `${name}.json`), delay)
  const stores = {
    alerts: at('security_alert_options'),
    security: at('view_security'),
    layout: at('camera_layout'),
    app: at('main_preferences'),
    diagnostics: at('alert_diagnostics', 1000),
    alertHistory: at('alert_local_history')
  }
  migrateKeys(stores.alerts, RENAMED_ALERT_KEYS)
  migrateKeys(stores.security, RENAMED_SECURITY_KEYS)
  migrateKeys(stores.app, {}, RENAMED_PREFIXES)
  return stores
}

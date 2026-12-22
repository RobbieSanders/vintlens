// Port of RecordingFields: read-only, value-free inspection of history event metadata.
import { registrableDomain, shape, provider, signatureShape, suppliedClip, trusted, value, parseHttpUrl } from './eventClip'
import { isObject, type Json } from './json'

const MEDIA = new Set(['clip', 'clips', 'clipid', 'clip_id', 'video', 'videos', 'videoid', 'video_id', 'recording', 'recordings', 'recordingid', 'recording_id',
  'media', 'mediaid', 'media_id', 'thumbnail', 'thumbnailurl', 'thumbnail_url', 'image', 'imageurl', 'image_url',
  'playback', 'playbackurl', 'playback_url', 'stream', 'streamurl', 'stream_url', 'url', 'uri', 'href', 'duration', 'durationms', 'duration_ms',
  'start', 'end', 'starttime', 'endtime', 'start_time', 'end_time', 'eventid', 'event_id', 'id', '_id', 'eid', 'vid', 'cid', 'rid',
  'recordingurl', 'recording_url', 'clipurl', 'clip_url', 'video_url', 'videourl', 'downloadurl', 'download_url', 'hls', 'playlist',
  'clu', 'clen', 'clpt', 'thu', 'storage_provider', 'detection_event_id', 'did', 'edat', 'recordingavailable', 'hasrecording', 'hasvideo', 'hasclip', 'has_video', 'has_clip', 'has_recording', 'md', 'meta', 'metadata', 'data', 'pnlctx'])

type Counts = Map<string, number>
const sorted = (m: Counts): [string, number][] => [...m.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
const count = (m: Counts, key: string): void => { m.set(key, (m.get(key) ?? 0) + 1) }
export const formatMap = (m: Counts): string => '{' + sorted(m).map(([k, v]) => `${k}=${v}`).join(', ') + '}'

function shortLabel(raw: string): string {
  const s = raw.trim()
  if (s === '') return 'Empty'
  if (s.length > 32 || !/^[A-Za-z][A-Za-z _-]{0,31}$/.test(s) || /(secret|token|password|credential|bearer|signature|session|authorization)/.test(s.toLowerCase())) return 'Non-enum value withheld'
  return s
}

function thumbnailRelation(clip: string, thumbnail: string): string {
  if (clip === '') return 'No clip reference'
  const url = parseHttpUrl(thumbnail)
  if (!url || url.protocol !== 'https:') return 'No HTTPS thumbnail'
  if (!/^[A-Za-z0-9_.-]{1,240}$/.test(clip)) return 'Clip not a simple filename'
  const file = clip.toLowerCase()
  const stem = file.endsWith('.mp4') ? file.substring(0, file.length - 4) : file
  if (stem.length < 8) return 'Filename stem too short'
  for (const segment of url.pathname.split('/').filter(Boolean)) {
    let s: string
    try { s = decodeURIComponent(segment).toLowerCase() } catch { s = segment.toLowerCase() }
    if (s === file) return 'Exact clip filename in thumbnail path'
    if (s.startsWith(stem + '.') || s === stem) return 'Matching filename stem'
  }
  return 'No exact filename relationship'
}

function clipType(raw: string): string {
  const s = raw.toLowerCase().trim()
  if (s === '') return 'Empty'
  if (/^(mp4|video\/mp4|hls|m3u8|video|event|motion|doorbell|person|cloud|edge|local|dvr)$/.test(s)) return s
  return 'Other type'
}

function lengthRange(raw: unknown): string {
  if (typeof raw !== 'number') return 'Missing or not numeric'
  if (!Number.isFinite(raw) || raw < 0) return 'Invalid'
  if (raw === 0) return 'Zero'
  if (raw <= 60) return '1–60'
  if (raw <= 600) return '61–600'
  if (raw <= 60000) return '601–60000'
  return 'Above 60000'
}

const safeKey = (key: string): boolean => /^[a-z_][a-z0-9_]{0,31}$/.test(key) && !/(password|passwd|secret|token|cookie|credential|authorization|email|username|apikey|api_key|session|signature|signed|bearer|private_key)/.test(key)
const referenceKey = (key: string): boolean => /(clip|video|record|playback|media|stream|thumbnail|url|uri|path|file|playlist|storage|provider)/.test(key) || ['clu', 'thu', 'clpt', 'hdt'].includes(key)
const type = (v: unknown): string => isObject(v) ? 'object' : Array.isArray(v) ? 'array' : typeof v === 'string' ? 'text' : typeof v === 'number' ? 'number' : typeof v === 'boolean' ? 'boolean' : 'null'

export class RecordingFields {
  private kinds: Counts = new Map(); private fields: Counts = new Map(); private additional: Counts = new Map()
  private identifierPresence: Counts = new Map(); private fieldsByKind = new Map<string, Set<string>>()
  private clipShapes: Counts = new Map(); private thumbnailShapes: Counts = new Map(); private providers: Counts = new Map()
  private clipTypes: Counts = new Map(); private lengthRanges: Counts = new Map(); private nested: Counts = new Map(); private nestedReferences: Counts = new Map()
  private serviceDomains: Counts = new Map(); private providerLabels: Counts = new Map(); private typeLabels: Counts = new Map()
  private hdReferenceShapes: Counts = new Map(); private thumbnailRelations: Counts = new Map()
  private thumbnailAuth: Counts = new Map(); private clipAuth: Counts = new Map(); private hdAuth: Counts = new Map(); private directSources: Counts = new Map()
  private events = 0; private unknownFields = 0; private emptyEventData = 0; private nonemptyEventData = 0

  private inspectEventData(v: unknown, prefix: string, depth: number, budget: { n: number }): void {
    if (depth > 4 || budget.n >= 100) return
    if (isObject(v)) {
      for (const original of Object.keys(v)) {
        if (budget.n >= 100) break
        const key = original.toLowerCase(); budget.n++
        if (!safeKey(key)) continue
        const item = v[original], path = `${prefix}.${key}`, label = `${path} (${type(item)})`
        if (this.nested.size < 100 || this.nested.has(label)) count(this.nested, label)
        if (typeof item === 'string' && referenceKey(key)) {
          const ref = `${path} = ${shape(item.trim())}`
          if (this.nestedReferences.size < 80 || this.nestedReferences.has(ref)) count(this.nestedReferences, ref)
        }
        this.inspectEventData(item, path, depth + 1, budget)
      }
    } else if (Array.isArray(v)) {
      for (let i = 0; i < Math.min(v.length, 5) && budget.n < 100; i++) { budget.n++; this.inspectEventData(v[i], prefix + '[]', depth + 1, budget) }
    }
  }

  inspect(event: Json, kind: string): void {
    this.events++; count(this.kinds, kind)
    count(this.clipShapes, shape(value(event, 'clu')))
    count(this.thumbnailShapes, shape(value(event, 'thu')))
    count(this.providers, provider(value(event, 'storage_provider')))
    count(this.clipTypes, clipType(value(event, 'clpt')))
    count(this.lengthRanges, lengthRange(event.clen))
    const thumbnail = value(event, 'thu'), clip = value(event, 'clu')
    count(this.serviceDomains, registrableDomain(thumbnail))
    count(this.providerLabels, shortLabel(value(event, 'storage_provider')))
    count(this.typeLabels, shortLabel(value(event, 'clpt')))
    count(this.hdReferenceShapes, shape(value(event, 'hdt')))
    count(this.thumbnailRelations, thumbnailRelation(clip, thumbnail))
    count(this.thumbnailAuth, signatureShape(thumbnail))
    count(this.clipAuth, signatureShape(value(event, 'clpt')))
    count(this.hdAuth, signatureShape(value(event, 'hdt')))
    count(this.directSources, trusted(suppliedClip(event)) !== null ? 'Explicit compatible clip address' : 'No explicit compatible clip address')
    const edat = isObject(event.edat) ? event.edat : null
    if (!edat || Object.keys(edat).length === 0) this.emptyEventData++
    else { this.nonemptyEventData++; this.inspectEventData(edat, 'edat', 0, { n: 0 }) }
    if (event._id !== undefined && event._id !== null) count(this.identifierPresence, kind)
    this.walk(event, '', 0, { n: 0 }, kind)
  }

  private walk(object: Json | null, prefix: string, depth: number, budget: { n: number }, kind: string): void {
    if (!object || depth > 3 || budget.n >= 100) return
    for (const key of Object.keys(object)) {
      if (budget.n >= 100) break
      budget.n++
      const normalized = key.toLowerCase(), candidate = MEDIA.has(normalized)
      if (!candidate && ['ts', 'icon', 'me', 'dn'].includes(normalized)) continue
      if (!candidate) this.unknownFields++
      if (!/^[a-z_][a-z0-9_]{0,31}$/.test(normalized) || /(password|passwd|secret|token|cookie|credential|authorization|email|username|apikey|api_key|session)/.test(normalized)) continue
      const item = object[key], path = `${prefix}${normalized} (${type(item)})`
      if (candidate) count(this.fields, path)
      else if (depth === 0 && this.additional.size < 80) count(this.additional, path)
      if (depth === 0) { if (!this.fieldsByKind.has(kind)) this.fieldsByKind.set(kind, new Set()); this.fieldsByKind.get(kind)!.add(path) }
      if (candidate && isObject(item)) this.walk(item, `${prefix}${normalized}.`, depth + 1, budget, kind)
      else if (candidate && Array.isArray(item)) {
        for (let i = 0; i < Math.min(item.length, 3) && budget.n < 100; i++) this.walk(isObject(item[i]) ? item[i] as Json : null, `${prefix}${normalized}[].`, depth + 1, budget, kind)
      }
    }
  }

  private static appendCounts(heading: string, counts: Counts): string {
    let b = `\n${heading}:\n`
    if (!counts.size) b += 'None\n'
    else for (const [k, v] of sorted(counts)) b += `${k}: ${v}\n`
    return b
  }

  retrievalReport(): string {
    let b = `Recording retrieval investigation (v0.32)\nEvents inspected: ${this.events}\nEvent types: ${formatMap(this.kinds)}`
    b += RecordingFields.appendCounts('Thumbnail authorization format', this.thumbnailAuth)
    b += RecordingFields.appendCounts('clpt authorization format', this.clipAuth)
    b += RecordingFields.appendCounts('hdt authorization format', this.hdAuth)
    b += RecordingFields.appendCounts('Direct clip sources', this.directSources)
    b += RecordingFields.appendCounts('Thumbnail public service domain (no subdomain or path)', this.serviceDomains)
    b += RecordingFields.appendCounts('Storage provider labels', this.providerLabels)
    b += RecordingFields.appendCounts('Clip type labels', this.typeLabels)
    b += RecordingFields.appendCounts('HD reference field shapes (hdt)', this.hdReferenceShapes)
    b += RecordingFields.appendCounts('Thumbnail and clip filename relationship', this.thumbnailRelations)
    b += RecordingFields.appendCounts('Clip reference shapes', this.clipShapes)
    b += RecordingFields.appendCounts('Thumbnail reference shapes', this.thumbnailShapes)
    b += RecordingFields.appendCounts('Storage categories', this.providers)
    b += RecordingFields.appendCounts('Recognized clip type labels', this.clipTypes)
    b += RecordingFields.appendCounts('Clip length ranges (units not established)', this.lengthRanges)
    b += `\nEvent data objects: nonempty ${this.nonemptyEventData} · empty or absent ${this.emptyEventData}\n`
    b += RecordingFields.appendCounts('Nested event data field names and types', this.nested)
    b += RecordingFields.appendCounts('Nested media reference shapes', this.nestedReferences)
    return b + '\nRead-only metadata inspection. Only short provider/type labels and registrable thumbnail domains are displayed; no full URLs, paths, queries, IDs, filenames, credentials or video. No guessed endpoints are contacted. A reference does not establish recording access.'
  }

  report(): string {
    let b = `Recognized camera events inspected: ${this.events}\nEvent types: ${formatMap(this.kinds)}\n\nPotential recording-related field names and types (counts):\n`
    if (!this.fields.size) b += 'None of the known candidate fields were returned.\n'
    else for (const [k, v] of sorted(this.fields)) b += `${k}: ${v}\n`
    b += `\n\nClip reference shapes (no values): ${formatMap(this.clipShapes)}\nThumbnail reference shapes: ${formatMap(this.thumbnailShapes)}\nStorage categories: ${formatMap(this.providers)}`
    b += `\nEvents containing an identifier (values hidden): ${formatMap(this.identifierPresence)}`
    b += '\n\nAdditional top-level field names and types:\n'
    if (!this.additional.size) b += 'None to display.\n'
    else for (const [k, v] of sorted(this.additional)) b += `${k}: ${v}\n`
    b += '\nTop-level field presence by event type:\n'
    for (const [k, v] of [...this.fieldsByKind.entries()].sort(([a], [c]) => (a < c ? -1 : 1))) b += `${k}: [${[...v].sort().join(', ')}]\n`
    return b + `\nOther field occurrences (including filtered fields): ${this.unknownFields}\n\nThis report checks only the existing panel history response. A field is not proof of playback support. No field values, URLs, tokens, account IDs or recordings are shown or saved.`
  }
}

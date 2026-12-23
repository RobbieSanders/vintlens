// Ports of LocalMotionDetector, PersonPresence, PersonValidation, LocalClipHandoff and
// TimeShiftPlaylist tests.
import { describe, expect, it } from 'vitest'
import { TimeShiftPlaylist } from '../src/main/core/timeShiftPlaylist'
import { Framing, LocalClipHandoff, LocalMotionDetector, PersonPresence, SceneBackground, Tracker, computeRoiCrop, detectContentBounds, enhance, reject, type Box } from '../src/main/motion/logic'
import { categoryForCocoClass, decodeDfine, decodeYolox, nms } from '../src/main/motion/yolox'
import { addMaskedBox, boxAllowedByZone, parseZone, serializeZone, zoneSummary } from '../src/shared/zones'

const box = (l: number, t: number, r: number, b: number): Box => ({ left: l, top: t, right: r, bottom: b, confidence: 43 })

describe('LocalMotionDetector', () => {
  it('detects single localized change and ignores global brightness', () => {
    const d = new LocalMotionDetector()
    const base = new Uint8Array(100).fill(60), bright = new Uint8Array(100).fill(100)
    expect(d.update(base, 8)).toBe(false)
    expect(d.update(bright, 8)).toBe(false)
    expect(d.score()).toBe(0)
    const changed = bright.slice(); changed.fill(200, 0, 25)
    expect(d.update(changed, 8)).toBe(true)
    expect(d.score()).toBe(25)
    expect(d.update(changed, 8)).toBe(false)
    expect(d.update(bright, 8)).toBe(true)
    d.reset()
    expect(d.update(changed, 8)).toBe(false)
  })
  it('sensitivity controls small changes', () => {
    const d = new LocalMotionDetector()
    const first = new Uint8Array(100), second = first.slice(); second.fill(100, 0, 5)
    d.update(first, 4)
    expect(d.update(second, 4)).toBe(true)
    expect(d.update(first, 15)).toBe(false)
  })
})

describe('PersonPresence', () => {
  it('alerts once while present and rearms after observed absence', () => {
    const p = new PersonPresence()
    expect(p.observe(true, 0)).toBe(true)
    expect(p.observe(true, 1000)).toBe(false)
    expect(p.observe(false, 2000)).toBe(false)
    expect(p.observe(true, 3000)).toBe(false)
    expect(p.observe(false, 4000)).toBe(false)
    expect(p.observe(false, 8000)).toBe(false)
    expect(p.observe(false, 12000)).toBe(false)
    expect(p.observe(true, 13000)).toBe(true)
  })
  it('paused camera does not count as observed absence', () => {
    const p = new PersonPresence()
    expect(p.observe(true, 0)).toBe(true)
    p.observe(false, 1000)
    p.pause()
    expect(p.observe(true, 60000)).toBe(false)
  })
  it('fires loitering once per continuous presence episode and rearms after absence', () => {
    const p = new PersonPresence()
    expect(p.observe(true, 0)).toBe(true)
    expect(p.checkLingering(10000, 15000)).toBe(false)
    expect(p.checkLingering(15000, 15000)).toBe(true)
    expect(p.checkLingering(20000, 15000)).toBe(false)
    p.observe(false, 21000); p.observe(false, 25000); p.observe(false, 30000)
    expect(p.isPresent()).toBe(false)
    expect(p.observe(true, 31000)).toBe(true)
    expect(p.checkLingering(46000, 15000)).toBe(true)
  })
  it('tracks person, vehicle, and animal presence independently without suppressing person alerts or firing false lingering', () => {
    const p = new PersonPresence()
    // Vehicle arrives at t = 0 and stays past lingerMs (15 s).
    expect(p.observe(true, 0, 'vehicle')).toBe(true)
    expect(p.isPresent('vehicle')).toBe(true)
    expect(p.isPresent('person')).toBe(false)
    expect(p.isPresent()).toBe(true)
    expect(p.checkLingering(20000, 15000, 'person')).toBe(false)
    // Person arrives at t = 20000 while vehicle is still present: MUST enter (not suppressed) and MUST NOT linger immediately.
    expect(p.observe(true, 20000, 'person')).toBe(true)
    expect(p.checkLingering(20000, 15000, 'person')).toBe(false)
    expect(p.checkLingering(34999, 15000, 'person')).toBe(false)
    expect(p.checkLingering(35000, 15000, 'person')).toBe(true)
    expect(p.checkLingering(36000, 15000, 'person')).toBe(false)
  })
})

describe('PersonValidation', () => {
  it('rejects room-sized false positive', () => {
    expect(reject(box(0.16, 0, 0.98, 1), 'Full frame')).not.toBeNull()
    expect(reject(box(0.1, 0.4, 0.8, 0.65), 'Full frame')).not.toBeNull()
    expect(reject(box(0.4, 0.3, 0.57, 0.85), 'Full frame')).toBeNull()
    expect(reject(box(0.4, 0.4, 0.65, 0.75), 'Full frame')).toBeNull()
    // High-confidence close-up indoor person (upper body / close to camera) is allowed.
    expect(reject({ left: 0.1, top: 0.1, right: 0.9, bottom: 0.95, confidence: 78 }, 'Full frame')).toBeNull()
  })
  it('exclusion is optional', () => {
    const b = box(0.4, 0.05, 0.5, 0.25)
    expect(reject(b, 'Full frame')).toBeNull()
    expect(reject(b, 'Ignore top 20%')).not.toBeNull()
  })
  it('requires three spatially consistent frames', () => {
    const t = new Tracker()
    expect(t.observe([box(0.4, 0.3, 0.55, 0.8)], 1000)).toBe(false)
    expect(t.observe([box(0.43, 0.3, 0.58, 0.8)], 2000)).toBe(false)
    expect(t.observe([box(0.46, 0.3, 0.61, 0.8)], 3000)).toBe(true)
    expect(t.observe([], 4000)).toBe(false)
    expect(t.observe([box(0.1, 0.3, 0.25, 0.8)], 5000)).toBe(false)
    expect(t.observe([box(0.7, 0.3, 0.85, 0.8)], 6000)).toBe(false)
    expect(t.streak()).toBe(1)
    expect(t.observe([box(0.7, 0.3, 0.85, 0.8)], 25000)).toBe(false)
    expect(t.streak()).toBe(1)
  })
  it('enhancement does not modify original or color image', () => {
    const gray = new Uint8Array([0x20, 0x20, 0x20, 0x24, 0x24, 0x24, 0x30, 0x30, 0x30, 0x60, 0x60, 0x60])
    const copy = gray.slice()
    expect(enhance(gray, 2, 2, true).applied).toBe(true)
    expect(gray).toEqual(copy)
    const color = new Uint8Array([255, 0, 0, 255, 0, 0, 255, 0, 0, 255, 0, 0])
    expect(enhance(color, 2, 2, true).applied).toBe(false)
  })
  it('balanced allows missed frames but not expired ones', () => {
    const t = new Tracker()
    const one = [box(0.4, 0.3, 0.55, 0.8)]
    expect(t.observe(one, 1000, 'Balanced')).toBe(false)
    expect(t.observe([], 2000, 'Balanced')).toBe(false)
    expect(t.observe(one, 3000, 'Balanced')).toBe(true)
    t.reset(); expect(t.observe(one, 1000, 'Responsive')).toBe(true)
    t.reset(); expect(t.observe(one, 1000, 'Balanced')).toBe(false)
    for (let j = 2; j <= 5; j++) expect(t.observe([], j * 1000, 'Balanced')).toBe(false)
    expect(t.observe(one, 6000, 'Balanced')).toBe(false)
  })
  it('letterbox and zoom map to original frame', () => {
    const full = new Framing(320, 180, 320, 320, false)
    expect(full.padY).toBeCloseTo(70, 2)
    expect(full.map(0.1, 0, 0.3, 0.1, 50)).toBeNull()
    let b = full.map(0.4, 0.3125, 0.6, 0.6875, 50)
    expect(b).not.toBeNull()
    expect(b!.left).toBeCloseTo(0.4, 3)
    expect(b!.top).toBeCloseTo(1 / 6, 3)
    const zoom = new Framing(320, 180, 320, 320, true)
    b = zoom.map(0.3, 0.2, 0.7, 0.8, 50)
    expect(b).not.toBeNull()
    expect(b!.left).toBeCloseTo(0.3875, 3)
    expect(zoom.map(0, 0, 1, 1, 50)).toBeNull()
  })
})

describe('LocalClipHandoff', () => {
  it('holds worker until popup registers request', () => {
    const h = new LocalClipHandoff()
    expect(h.beginDelivery('first')).toBe(true)
    expect(h.deliveryPending()).toBe(true)
    expect(h.beginDelivery('second')).toBe(false)
    h.cancelRequest()
    expect(h.deliveryPending()).toBe(true)
    expect(h.request('first')).toBe(true)
    h.finishDelivery('other')
    expect(h.deliveryPending()).toBe(true)
    h.finishDelivery('first')
    expect(h.deliveryPending()).toBe(false)
    expect(h.canPoll('first')).toBe(true)
    expect(h.markResult('first')).toBe(true)
    expect(h.canPoll('first')).toBe(false)
    expect(h.markResult('first')).toBe(false)
    expect(h.complete('first')).toBe(true)
    expect(h.requested('first')).toBe(false)
  })
  it('stale result cannot complete new request', () => {
    const h = new LocalClipHandoff()
    expect(h.beginDelivery('first')).toBe(true)
    expect(h.request('first')).toBe(true)
    h.finishDelivery('first')
    expect(h.markResult('first')).toBe(true)
    h.cancelRequest()
    expect(h.beginDelivery('second')).toBe(true)
    expect(h.request('first')).toBe(false)
    expect(h.request('second')).toBe(true)
    h.finishDelivery('second')
    expect(h.complete('first')).toBe(false)
    expect(h.canPoll('second')).toBe(true)
    expect(h.complete('second')).toBe(true)
  })
  it('rejected or timed-out popup does not keep request', () => {
    const h = new LocalClipHandoff()
    expect(h.beginDelivery('first')).toBe(true)
    h.finishDelivery('first')
    expect(h.request('first')).toBe(false)
    expect(h.requested('first')).toBe(false)
    expect(h.beginDelivery('second')).toBe(true)
    expect(h.request('second')).toBe(true)
    h.finishDelivery('second')
    expect(h.complete('second')).toBe(true)
    expect(h.markResult('second')).toBe(false)
  })
})

describe('TimeShiftPlaylist', () => {
  it('normalizes live sequence and drops end marker', () => {
    const p = TimeShiftPlaylist.parse('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXTINF:10,\nsegment-00000041.ts\n#EXTINF:9.5,\nsegment-00000042.ts\n#EXT-X-ENDLIST\n', 30)
    expect(p.firstSequence).toBe(41)
    expect(p.lastSequence).toBe(42)
    expect(p.durationMs).toBe(19500)
    expect(p.manifest()).toContain('#EXT-X-MEDIA-SEQUENCE:41')
    expect(p.manifest()).not.toContain('ENDLIST')
  })
  it('rejects non-local paths and keeps newest run', () => {
    const p = TimeShiftPlaylist.parse('#EXTM3U\n#EXTINF:10,\n../segment-0001.ts\n#EXTINF:10,\nsegment-00000007.ts\n#EXTINF:10,\nsegment-00000009.ts\n#EXTINF:11,\nsegment-00000010.ts\n', 1)
    expect(p.firstSequence).toBe(10)
    expect(p.durationMs).toBe(11000)
    expect(p.segments.length).toBe(1)
  })
  it('retention keeps newest contiguous segments within budget', () => {
    const p = TimeShiftPlaylist.parse('#EXTM3U\n#EXTINF:5,\nsegment-00000001.ts\n#EXTINF:5,\nsegment-00000002.ts\n#EXTINF:5,\nsegment-00000003.ts\n', 10)
    const v = p.retainSuffix(15000, 20, () => 10)
    expect(v.firstSequence).toBe(2)
    expect(v.lastSequence).toBe(3)
    expect(v.durationMs).toBe(10000)
    expect(p.retainSuffix(5000, 100, () => 10).segments.length).toBe(1)
    expect(p.retainSuffix(15000, 100, name => (name.includes('00000002') ? 0 : 10)).segments.length).toBe(1)
  })
  it('keeps the fMP4 init segment map', () => {
    const p = TimeShiftPlaylist.parse('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:3.0,\nsegment-00000005.m4s\n', 10)
    expect(p.initSegment).toBe('init.mp4')
    expect(p.manifest(1)).toContain('#EXT-X-MAP:URI="init.mp4"')
    expect(TimeShiftPlaylist.parse('#EXTM3U\n#EXT-X-MAP:URI="../x.mp4"\n', 10).initSegment).toBeNull()
  })
})

describe('YOLOX-s decoder and multi-class NMS', () => {
  it('maps COCO classes into person, vehicle and animal categories', () => {
    expect(categoryForCocoClass(0)).toBe('person')
    expect(categoryForCocoClass(2)).toBe('vehicle')
    expect(categoryForCocoClass(7)).toBe('vehicle')
    expect(categoryForCocoClass(16)).toBe('animal')
    expect(categoryForCocoClass(50)).toBeNull()
  })
  it('decodes grid anchors, respects enabled classes, and applies class-aware NMS', () => {
    const out = new Float32Array(8400 * 85)
    // Anchor row 0 (stride 8, gx=0, gy=0): person at ~80px center
    out[0] = 10; out[1] = 10; out[2] = Math.log(8); out[3] = Math.log(16); out[4] = 0.9; out[5 + 0] = 0.95
    // Anchor row 1 (stride 8, gx=1, gy=0): overlapping duplicate person with lower confidence
    out[85 + 0] = 9; out[85 + 1] = 10; out[85 + 2] = Math.log(8); out[85 + 3] = Math.log(16); out[85 + 4] = 0.8; out[85 + 5 + 0] = 0.85
    // Anchor row 2 (stride 8, gx=2, gy=0): car (class 2)
    out[170 + 0] = 40; out[170 + 1] = 30; out[170 + 2] = Math.log(20); out[170 + 3] = Math.log(10); out[170 + 4] = 0.9; out[170 + 5 + 2] = 0.9

    const personOnly = decodeYolox(out, 640, 0.5, new Set(['person']))
    expect(personOnly.candidates.length).toBe(2)
    expect(nms(personOnly.candidates).length).toBe(1)
    expect(nms(personOnly.candidates)[0].label).toBe('person')

    const both = decodeYolox(out, 640, 0.5, new Set(['person', 'vehicle']))
    const kept = nms(both.candidates)
    expect(kept.length).toBe(2)
    expect(kept.map(b => b.label).sort()).toEqual(['person', 'vehicle'])
  })
  it('rejects non-security COCO classes like tv or chair even when person score exceeds threshold', () => {
    const out = new Float32Array(8400 * 85)
    // Anchor row 0: TV (class 62 = 0.85) with secondary person hallucination (class 0 = 0.65), obj = 0.9
    // Previously, skipping non-security classes reported this as Person 59%.
    out[0] = 20; out[1] = 20; out[2] = Math.log(12); out[3] = Math.log(24); out[4] = 0.9
    out[5 + 0] = 0.65
    out[5 + 62] = 0.85
    // Anchor row 1: Car (class 2 = 0.90) with secondary person score (class 0 = 0.60) when vehicles disabled.
    out[85 + 0] = 40; out[85 + 1] = 20; out[85 + 2] = Math.log(20); out[85 + 3] = Math.log(12); out[85 + 4] = 0.95
    out[85 + 5 + 0] = 0.60
    out[85 + 5 + 2] = 0.90
    // Anchor row 2: Genuine person (class 0 = 0.92, tv = 0.05)
    out[170 + 0] = 10; out[170 + 1] = 10; out[170 + 2] = Math.log(8); out[170 + 3] = Math.log(18); out[170 + 4] = 0.9
    out[170 + 5 + 0] = 0.92
    out[170 + 5 + 62] = 0.05

    const res = decodeYolox(out, 640, 0.5, new Set(['person']))
    expect(res.candidates.length).toBe(1)
    expect(res.candidates[0].label).toBe('person')
    expect(res.candidates[0].confidence).toBe(83)
  })
  it('decodes D-FINE transformer logits/boxes, respects 80-class argmax, and converts cxcywh', () => {
    const logits = new Float32Array(3 * 80).fill(-8)
    const boxes = new Float32Array(3 * 4)
    // Query 0: TV (class 62 = +2.5 -> 92%) beats person (class 0 = +0.5 -> 62%) -> rejected
    logits[0 * 80 + 0] = 0.5
    logits[0 * 80 + 62] = 2.5
    boxes.set([0.85, 0.5, 0.2, 0.5], 0)
    // Query 1: Genuine person (class 0 = +2.0 -> 88%) at center [0.5, 0.5], size [0.2, 0.4]
    logits[1 * 80 + 0] = 2.0
    boxes.set([0.5, 0.5, 0.2, 0.4], 4)
    // Query 2: Dog (class 16 = +1.8 -> 86%)
    logits[2 * 80 + 16] = 1.8
    boxes.set([0.2, 0.7, 0.1, 0.2], 8)

    const personOnly = decodeDfine(logits, boxes, 0.6, new Set(['person']))
    expect(personOnly.candidates).toHaveLength(1)
    expect(personOnly.candidates[0].label).toBe('person')
    expect(personOnly.candidates[0].confidence).toBe(88)
    expect(personOnly.candidates[0].left).toBeCloseTo(0.4, 3)
    expect(personOnly.candidates[0].top).toBeCloseTo(0.3, 3)
    expect(personOnly.candidates[0].right).toBeCloseTo(0.6, 3)
    expect(personOnly.candidates[0].bottom).toBeCloseTo(0.7, 3)

    const withAnimals = decodeDfine(logits, boxes, 0.6, new Set(['person', 'animal']))
    expect(withAnimals.candidates.map(b => b.label).sort()).toEqual(['animal', 'person'])
  })
  it('allows wide aspect ratio for vehicles while rejecting wide person false positives', () => {
    const wide = { left: 0.2, top: 0.4, right: 0.6, bottom: 0.65, confidence: 80 }
    expect(reject({ ...wide, label: 'person' }, 'Full frame')).not.toBeNull()
    expect(reject({ ...wide, label: 'vehicle' }, 'Full frame')).toBeNull()
  })
})

describe('AI content bounds & Motion-ROI zoom helpers', () => {
  it('trims solid black pillarboxes while leaving normal and pitch-black frames untouched', () => {
    const w = 640, h = 360
    const pillarboxed = new Uint8Array(w * h * 3)
    for (let y = 0; y < h; y++) {
      for (let x = 140; x < 500; x++) {
        const i = (y * w + x) * 3
        pillarboxed[i] = 120; pillarboxed[i + 1] = 125; pillarboxed[i + 2] = 130
      }
    }
    const bounds = detectContentBounds(pillarboxed, w, h)
    expect(bounds.x).toBeGreaterThanOrEqual(136)
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(504)
    expect(bounds.y).toBe(0)
    expect(bounds.height).toBe(h)

    // Pitch-black frame must not be trimmed
    const pitchBlack = new Uint8Array(w * h * 3)
    expect(detectContentBounds(pitchBlack, w, h)).toEqual({ x: 0, y: 0, width: w, height: h })

    // Normal full-frame scene stays untouched
    const lit = new Uint8Array(w * h * 3).fill(100)
    expect(detectContentBounds(lit, w, h)).toEqual({ x: 0, y: 0, width: w, height: h })
  })

  it('locates a focused moving region and expands it into a padded square ROI crop', () => {
    const w = 160, h = 90
    const bg = new SceneBackground()
    const base = new Uint8Array(w * h * 3).fill(80)
    bg.evaluate(base, w, h, [], false)
    // Still frame -> no ROI
    expect(bg.motionRegion(base, w, h)).toBeNull()

    // Person moving in right-center kitchen area
    const moved = base.slice()
    for (let y = 30; y < 55; y++) {
      for (let x = 90; x < 108; x++) {
        const i = (y * w + x) * 3
        moved[i] = 210; moved[i + 1] = 190; moved[i + 2] = 180
      }
    }
    const roi = bg.motionRegion(moved, w, h)
    expect(roi).not.toBeNull()
    expect(roi!.left).toBeGreaterThan(0.5)
    expect(roi!.right).toBeLessThan(0.75)

    const crop = computeRoiCrop({ x: 0, y: 0, width: 640, height: 360 }, roi!, 640, 360)
    expect(crop).not.toBeNull()
    expect(crop!.width).toBe(crop!.height)
    expect(crop!.x).toBeGreaterThan(100)
    expect(crop!.x + crop!.width).toBeLessThanOrEqual(640)
  })
})

describe('SceneBackground static-object suppression', () => {
  const makeRgb = (w: number, h: number, fill: number, patch?: { x0: number; y0: number; x1: number; y1: number; val: number }): Uint8Array => {
    const buf = new Uint8Array(w * h * 3).fill(fill)
    if (patch) {
      for (let y = patch.y0; y < patch.y1; y++) {
        for (let x = patch.x0; x < patch.x1; x++) {
          const o = (y * w + x) * 3
          buf[o] = buf[o + 1] = buf[o + 2] = patch.val
        }
      }
    }
    return buf
  }

  it('rejects a static TV wall across steady frames and global brightness shifts', () => {
    const bg = new SceneBackground()
    const w = 40, h = 24
    const tvBox: Box = { left: 0.75, top: 0.25, right: 0.95, bottom: 0.75, confidence: 56, label: 'person' }
    const room = makeRgb(w, h, 80, { x0: 30, y0: 6, x1: 38, y1: 18, val: 20 })
    // Frame 1 establishes the static baseline.
    expect(bg.evaluate(room, w, h, [tvBox], false).active).toEqual([])
    // Frame 2: identical TV wall stays rejected.
    const r2 = bg.evaluate(room, w, h, [tvBox], false)
    expect(r2.active).toEqual([])
    expect(r2.staticRejected).toBe(1)
    // Frame 3: room lights brighten globally by +40; TV wall is still static background.
    const brighter = makeRgb(w, h, 120, { x0: 30, y0: 6, x1: 38, y1: 18, val: 60 })
    const r3 = bg.evaluate(brighter, w, h, [tvBox], false)
    expect(r3.active).toEqual([])
    expect(r3.staticRejected).toBe(1)
  })

  it('accepts a person walking into view and keeps tracking them while sitting still', () => {
    const bg = new SceneBackground()
    const w = 40, h = 24
    const empty = makeRgb(w, h, 90)
    const personBox: Box = { left: 0.25, top: 0.25, right: 0.5, bottom: 0.75, confidence: 82, label: 'person' }
    const withPerson = makeRgb(w, h, 90, { x0: 10, y0: 6, x1: 20, y1: 18, val: 200 })

    bg.evaluate(empty, w, h, [], false)
    const entered = bg.evaluate(withPerson, w, h, [personBox], false)
    expect(entered.active.length).toBe(1)
    expect(entered.staticRejected).toBe(0)

    // Person sits completely still for 15 frames while presence is active: background inside box stays frozen.
    for (let i = 0; i < 15; i++) {
      const still = bg.evaluate(withPerson, w, h, [personBox], true)
      expect(still.active.length).toBe(1)
    }
  })

  it('re-seeds cleanly on a full-frame IR cut-filter flip without triggering static false alerts', () => {
    const bg = new SceneBackground()
    const w = 40, h = 24
    const day = new Uint8Array(w * h * 3)
    const nightIr = new Uint8Array(w * h * 3)
    for (let i = 0; i < w * h; i++) {
      // Inverted contrast pattern across >80% of the frame (simulating IR cut switch).
      const d = i % 2 === 0 ? 30 : 200
      const n = i % 2 === 0 ? 200 : 30
      day[i * 3] = day[i * 3 + 1] = day[i * 3 + 2] = d
      nightIr[i * 3] = nightIr[i * 3 + 1] = nightIr[i * 3 + 2] = n
    }
    const tvBox: Box = { left: 0.7, top: 0.2, right: 0.95, bottom: 0.8, confidence: 62, label: 'person' }
    bg.evaluate(day, w, h, [], false)
    const flip = bg.evaluate(nightIr, w, h, [tvBox], false)
    expect(flip.active).toEqual([])
    expect(flip.staticRejected).toBe(1)
  })

  it('checkActivity skips AI inference on still scenes and wakes immediately on movement', () => {
    const bg = new SceneBackground()
    const w = 40, h = 24
    const room = makeRgb(w, h, 80, { x0: 30, y0: 6, x1: 38, y1: 18, val: 20 })
    // Before warmup, returns true so baseline can be seeded.
    expect(bg.checkActivity(room, w, h)).toBe(true)
    bg.evaluate(room, w, h, [], false)
    // Identical scene and uniform lighting shift both stay asleep.
    expect(bg.checkActivity(room, w, h)).toBe(false)
    expect(bg.checkActivity(makeRgb(w, h, 115, { x0: 30, y0: 6, x1: 38, y1: 18, val: 55 }), w, h)).toBe(false)
    // Person enters -> wakes AI immediately.
    const entered = makeRgb(w, h, 80, { x0: 10, y0: 6, x1: 20, y1: 18, val: 220 })
    expect(bg.checkActivity(entered, w, h)).toBe(true)
  })

  it('ignores motion inside masked zones during checkActivity and motionRegion', () => {
    const bg = new SceneBackground()
    const w = 40, h = 24
    const room = makeRgb(w, h, 80)
    bg.setZone(serializeZone({ mode: 'exclude', rects: [{ left: 0.7, top: 0, right: 1, bottom: 1 }] }))
    bg.evaluate(room, w, h, [], false)
    // Motion strictly inside masked right edge stays asleep and returns no ROI.
    const maskedMove = makeRgb(w, h, 80, { x0: 30, y0: 4, x1: 39, y1: 20, val: 220 })
    expect(bg.checkActivity(maskedMove, w, h)).toBe(false)
    expect(bg.motionRegion(maskedMove, w, h)).toBeNull()
    // Motion in unmasked left side wakes immediately and produces ROI.
    const activeMove = makeRgb(w, h, 80, { x0: 4, y0: 4, x1: 14, y1: 16, val: 220 })
    expect(bg.checkActivity(activeMove, w, h)).toBe(true)
    expect(bg.motionRegion(activeMove, w, h)).not.toBeNull()
  })

  it('evaluates ground-plane feet anchor for include zones so tall people standing on a porch are allowed', () => {
    const porch = parseZone(serializeZone({ mode: 'include', rects: [{ left: 0.2, top: 0.6, right: 0.8, bottom: 1.0 }] }))
    // Person standing on porch: torso center is at y = 0.52 (above 0.6), feet are at y = 0.90 (inside porch).
    const tallPerson = { left: 0.4, top: 0.14, right: 0.6, bottom: 0.90, confidence: 88, label: 'person' as const }
    expect(boxAllowedByZone(tallPerson, porch, 'center')).toBe(false)
    expect(boxAllowedByZone(tallPerson, porch, 'ground')).toBe(true)
    expect(reject(tallPerson, serializeZone(porch))).toBeNull()
  })
})

describe('custom camera detection zones', () => {
  it('supports legacy presets and custom include/exclude rectangles', () => {
    const legacy = parseZone('Ignore top 20%')
    expect(boxAllowedByZone({ left: 0.4, top: 0.02, right: 0.5, bottom: 0.18 }, legacy)).toBe(false)
    expect(boxAllowedByZone({ left: 0.4, top: 0.4, right: 0.5, bottom: 0.8 }, legacy)).toBe(true)

    const includeRaw = serializeZone({ mode: 'include', rects: [{ left: 0.2, top: 0.3, right: 0.7, bottom: 0.9 }] })
    expect(zoneSummary(includeRaw)).toBe('1 active zone')
    const include = parseZone(includeRaw)
    expect(boxAllowedByZone({ left: 0.4, top: 0.5, right: 0.5, bottom: 0.7 }, include)).toBe(true)
    expect(boxAllowedByZone({ left: 0.02, top: 0.05, right: 0.1, bottom: 0.2 }, include)).toBe(false)

    const excludeRaw = serializeZone({ mode: 'exclude', rects: [{ left: 0, top: 0, right: 0.3, bottom: 0.3 }] })
    expect(zoneSummary(excludeRaw)).toBe('1 masked zone')
    expect(reject({ left: 0.05, top: 0.05, right: 0.2, bottom: 0.25, confidence: 80, label: 'person' }, excludeRaw)).toBe('Inside masked zone')
    expect(reject({ left: 0.5, top: 0.4, right: 0.65, bottom: 0.8, confidence: 80, label: 'person' }, excludeRaw)).toBeNull()
  })

  it('adds one-click padded masked boxes, avoids duplicates, and preserves include zones', () => {
    const tvBox = { left: 0.8, top: 0.35, right: 0.96, bottom: 0.7 }
    const first = addMaskedBox('Full frame', tvBox)
    expect(first.added).toBe(true)
    expect(zoneSummary(first.serialized)).toBe('1 masked zone')
    expect(reject({ ...tvBox, confidence: 85, label: 'person' }, first.serialized)).toBe('Inside masked zone')

    // Masking the same spot again is a no-op.
    const dup = addMaskedBox(first.serialized, tvBox)
    expect(dup.added).toBe(false)

    // Never overwrites custom green include zones.
    const includeRaw = serializeZone({ mode: 'include', rects: [{ left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 }] })
    const kept = addMaskedBox(includeRaw, tvBox)
    expect(kept.added).toBe(false)
    expect(kept.serialized).toBe(includeRaw)
  })

  it('supports fine-tuned polygon masks (angled driveway trapezoids & concave cutouts)', () => {
    // Angled driveway trapezoid: narrow at top (street), wide at bottom (garage).
    const driveway = [
      { x: 0.35, y: 0.25 },
      { x: 0.65, y: 0.25 },
      { x: 0.92, y: 0.95 },
      { x: 0.08, y: 0.95 }
    ]
    const raw = serializeZone({ mode: 'include', rects: [], polygons: [driveway] })
    expect(zoneSummary(raw)).toBe('1 active zone')
    const parsed = parseZone(raw)
    expect(parsed.polygons?.length).toBe(1)
    expect(parsed.rects.length).toBe(0)
    // Center of driveway is allowed; top-left yard outside the angled edge is rejected.
    expect(boxAllowedByZone({ left: 0.45, top: 0.5, right: 0.55, bottom: 0.7 }, parsed)).toBe(true)
    expect(boxAllowedByZone({ left: 0.1, top: 0.25, right: 0.2, bottom: 0.4 }, parsed)).toBe(false)
    // Axis-aligned 4-point polygon round-trips cleanly as a compact rect.
    const boxPoly = [
      { x: 0.1, y: 0.2 },
      { x: 0.5, y: 0.2 },
      { x: 0.5, y: 0.6 },
      { x: 0.1, y: 0.6 }
    ]
    const compact = parseZone(serializeZone({ mode: 'exclude', rects: [], polygons: [boxPoly] }))
    expect(compact.rects.length).toBe(1)
    expect(compact.polygons).toBeUndefined()
  })

  it('survives null/bad rect entries, includes polygon boundary edges, and preserves bowtie polygons', () => {
    const raw = JSON.stringify({
      mode: 'include',
      rects: [null, 'bad', { left: 0.1, top: 0.1, right: 0.5, bottom: 0.5 }]
    })
    const parsed = parseZone(raw)
    expect(parsed.mode).toBe('include')
    expect(parsed.rects).toHaveLength(1)

    // Polygon touching right/bottom frame boundary (x = 1, y = 1) must include boundary points consistently with rects.
    const edgePoly = [{ x: 0.5, y: 0.5 }, { x: 1, y: 0.5 }, { x: 1, y: 1 }, { x: 0.6, y: 1 }]
    const z = parseZone(serializeZone({ mode: 'include', rects: [], polygons: [edgePoly] }))
    expect(boxAllowedByZone({ left: 1, top: 1, right: 1, bottom: 1 }, z)).toBe(true)

    // Symmetric bowtie polygon (zero signed shoelace area) is not silently dropped.
    const bowtie = [{ x: 0.1, y: 0.1 }, { x: 0.9, y: 0.9 }, { x: 0.9, y: 0.1 }, { x: 0.1, y: 0.9 }]
    const bowParsed = parseZone(serializeZone({ mode: 'exclude', rects: [], polygons: [bowtie] }))
    expect(bowParsed.mode).toBe('exclude')
    expect(bowParsed.polygons?.length).toBe(1)
  })

  it('preserves exact floating-point scores in decodeDfine and nms ordering', () => {
    const logits = new Float32Array(160).fill(-10)
    // Query 0: score = 0.436 -> logit = ln(0.436 / 0.564) ≈ -0.2574 (rounds to 44% but is < 0.44)
    logits[0] = Math.log(0.436 / (1 - 0.436))
    // Query 1: score = 0.444 -> logit = ln(0.444 / 0.556) ≈ -0.2249 (same rounded 44%, higher exact score)
    logits[80] = Math.log(0.444 / (1 - 0.444))
    const boxes = new Float32Array([0.5, 0.5, 0.2, 0.4, 0.5, 0.5, 0.2, 0.4])
    const decoded = decodeDfine(logits, boxes, 0.15, new Set(['person']))
    expect(decoded.candidates).toHaveLength(2)
    const suppressed = nms(decoded.candidates, 0.5, 10)
    expect(suppressed).toHaveLength(1)
    expect(suppressed[0].score!).toBeGreaterThan(0.44)
    expect(decoded.candidates[0].score!).toBeLessThan(0.44)
  })
})

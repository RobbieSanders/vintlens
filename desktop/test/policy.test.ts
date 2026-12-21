// Core security policy, alert priority window, timing, timestamp, and generic clip validation tests.
import { describe, expect, it } from 'vitest'
import * as AlertLogic from '../src/main/core/alertLogic'
import { AlertWindow } from '../src/main/core/alertLogic'
import * as EventTimestamp from '../src/main/core/eventTimestamp'
import * as SecurityPolicy from '../src/main/core/securityPolicy'
import { retryableClipError, trustedClipUrl } from '../src/main/recordings'

describe('SecurityPolicy', () => {
  it('remembered access expires and never exceeds session', () => {
    const now = 1000000000, end = now + SecurityPolicy.SESSION_MS
    expect(SecurityPolicy.rememberedUntil(now, end, now, 'balanced', 168, false)).toBe(now + 168 * 3600000)
    expect(SecurityPolicy.rememberedUntil(now - 168 * 3600000, end, now, 'balanced', 168, false)).toBe(0)
    expect(SecurityPolicy.rememberedUntil(now, end, now, 'balanced', 168, true)).toBe(0)
    expect(SecurityPolicy.rememberedUntil(now, end, now, 'strict', 168, false)).toBe(0)
    expect(SecurityPolicy.rememberedUntil(now, end, now, 'convenience', 168, false)).toBe(end)
    expect(SecurityPolicy.rememberedUntil(now, now + 1, now, 'balanced', 168, false)).toBe(now + 1)
    expect(SecurityPolicy.rememberedUntil(now + 1, end, now, 'balanced', 168, false)).toBe(0)
  })
  it('exactly thirty days expires', () => {
    const issued = 1000000
    expect(SecurityPolicy.valid(issued, issued, issued + SecurityPolicy.SESSION_MS - 1)).toBe(true)
    expect(SecurityPolicy.valid(issued, issued, issued + SecurityPolicy.SESSION_MS)).toBe(false)
  })
  it('rollback fails closed', () => {
    expect(SecurityPolicy.valid(1000000, 2000000, 1500000)).toBe(false)
  })
  it('recognizes person seen and keeps person preference independent', () => {
    expect(SecurityPolicy.kind('person_seen', '')).toBe('Person seen')
    expect(SecurityPolicy.kind('', 'Person seen')).toBe('Person seen')
    expect(SecurityPolicy.kind('person_detected', '')).toBe('Person seen')
    expect(SecurityPolicy.kind('', 'Doorbell button pressed')).toBe('Doorbell pressed')
    expect(SecurityPolicy.kind('unrecognized', '')).toBeNull()
    expect(SecurityPolicy.permitted('Person seen', 'Disarmed', true, true, true, true, true, false, true)).toBe(true)
    expect(SecurityPolicy.permitted('Person seen', 'Disarmed', true, true, true, true, true, true, false)).toBe(false)
    expect(SecurityPolicy.permitted('Person seen', 'Unknown', true, true, true, true, true, true, true)).toBe(false)
    expect(SecurityPolicy.permitted('Motion detected', 'Disarmed', true, true, true, true, true, false, true)).toBe(false)
  })
  it('recognizes doorbell wording from official app', () => {
    expect(SecurityPolicy.kind('', 'Someone rang your Doorbell')).toBe('Doorbell pressed')
    expect(SecurityPolicy.kind('', 'Someone rang the doorbell')).toBe('Doorbell pressed')
    expect(SecurityPolicy.kind('doorbell_rung', '')).toBe('Doorbell pressed')
    expect(SecurityPolicy.kind('', 'Doorbell battery low')).toBeNull()
    expect(SecurityPolicy.unknownEventCategory('', 'Doorbell battery low')).toBe('Doorbell-related')
    expect(SecurityPolicy.unknownEventCategory('', 'Private arbitrary name')).toBe('Other')
  })
  it('explicit event and alarm filters', () => {
    expect(SecurityPolicy.kind('person_lingering', '')).toBe('Person lingering')
    expect(SecurityPolicy.kind('armed_stay', 'Smart Deter enabled')).toBeNull()
    expect(SecurityPolicy.permitted('Person lingering', 'Armed Stay', true, true, false, true, true, false)).toBe(true)
    expect(SecurityPolicy.permitted('Motion detected', 'Armed Stay', true, true, false, true, true, false)).toBe(false)
    expect(SecurityPolicy.permitted('Person lingering', 'Unknown', true, true, true, true, true, true)).toBe(false)
    expect(SecurityPolicy.permitted('Doorbell pressed', 'Disarmed', true, true, false, true, true, true)).toBe(false)
  })
})

describe('AlertWindow', () => {
  it('disarmed prioritizes doorbell', () => {
    expect(AlertLogic.priority('Doorbell pressed', 'Disarmed')).toBe(4)
    expect(AlertLogic.priority('Person lingering', 'Disarmed')).toBe(3)
    expect(AlertLogic.priority('Person seen', 'Disarmed')).toBe(2)
    expect(AlertLogic.priority('Motion detected', 'Disarmed')).toBe(1)
    expect(AlertLogic.prefer('Doorbell pressed', 'Disarmed', 1, 'Person lingering', 'Disarmed', 2)).toBe(true)
  })
  it('armed stay prioritizes lingering', () => {
    expect(AlertLogic.priority('Person lingering', 'Armed Stay')).toBe(4)
    expect(AlertLogic.priority('Doorbell pressed', 'Armed Stay')).toBe(3)
    expect(AlertLogic.priority('Person seen', 'Armed Stay')).toBe(2)
    expect(AlertLogic.priority('Motion detected', 'Armed Stay')).toBe(1)
    expect(AlertLogic.prefer('Person lingering', 'Armed Stay', 1, 'Doorbell pressed', 'Armed Stay', 2)).toBe(true)
  })
  it('armed away prioritizes people over doorbell', () => {
    expect(AlertLogic.priority('Person lingering', 'Armed Away')).toBe(4)
    expect(AlertLogic.priority('Person seen', 'Armed Away')).toBe(3)
    expect(AlertLogic.priority('Doorbell pressed', 'Armed Away')).toBe(2)
    expect(AlertLogic.priority('Motion detected', 'Armed Away')).toBe(1)
    expect(AlertLogic.prefer('Person seen', 'Armed Away', 1, 'Doorbell pressed', 'Armed Away', 2)).toBe(true)
  })
  it('suppresses repeats and allows higher priority across polls', () => {
    const w = new AlertWindow()
    expect(w.allows('Motion detected', 'Armed Stay', '1', 1000)).toBe(true)
    w.delivered('Motion detected', 'Armed Stay', '1', 1000, 180000)
    expect(w.allows('Motion detected', 'Armed Stay', '1', 31000)).toBe(false)
    expect(w.remaining(31000)).toBe(150000)
    expect(w.allows('Doorbell pressed', 'Armed Stay', '1', 31000)).toBe(true)
    w.delivered('Doorbell pressed', 'Armed Stay', '1', 31000, 180000)
    expect(w.allows('Person seen', 'Armed Stay', '1', 61000)).toBe(false)
    expect(w.allows('Person lingering', 'Armed Stay', '1', 61000)).toBe(true)
    w.delivered('Person lingering', 'Armed Stay', '1', 61000, 180000)
    expect(w.allows('Doorbell pressed', 'Armed Stay', '1', 91000)).toBe(false)
    expect(w.allows('Person lingering', 'Armed Stay', '1', 240999)).toBe(false)
    expect(w.allows('Person seen', 'Armed Stay', '1', 241000)).toBe(true)
    w.delivered('Person seen', 'Armed Stay', '1', 241000, 180000)
    expect(w.allows('Person seen', 'Armed Stay', '1', 250000)).toBe(false)
    w.clear()
    expect(w.allows('Person seen', 'Armed Stay', '1', 250000)).toBe(true)
    expect(w.remaining(250000)).toBe(0)
  })
  it('changes priority when same panel changes mode', () => {
    const w = new AlertWindow()
    w.delivered('Doorbell pressed', 'Disarmed', '1', 1000, 180000)
    expect(w.allows('Person lingering', 'Disarmed', '1', 2000)).toBe(false)
    expect(w.allows('Person lingering', 'Armed Stay', '1', 2000)).toBe(true)
    expect(w.allows('Person seen', 'Armed Away', '1', 2000)).toBe(true)
    expect(w.allows('Doorbell pressed', 'Armed Stay', '1', 2000)).toBe(false)
    expect(w.allows('Person seen', 'Armed Away', '2', 2000)).toBe(false)
  })
  it('unknown mode and unknown kind fail closed', () => {
    const w = new AlertWindow()
    expect(AlertLogic.priority('Doorbell pressed', 'Unknown')).toBe(0)
    expect(AlertLogic.priority('Unknown', 'Armed Stay')).toBe(0)
    expect(w.allows('Doorbell pressed', 'Unknown', '1', 1000)).toBe(false)
    expect(w.allows('Unknown', 'Armed Stay', '1', 1000)).toBe(false)
    expect(AlertLogic.prefer('Person seen', 'Armed Stay', 3, 'Person seen', 'Armed Stay', 2)).toBe(true)
    expect(AlertLogic.prefer('Person seen', 'Armed Stay', 1, 'Person seen', 'Armed Stay', 2)).toBe(false)
  })
  it('validates duration and defaults to three minutes', () => {
    expect(AlertLogic.DEFAULT_SECONDS).toBe(180)
    expect(AlertLogic.durationSeconds(0)).toBe(180)
    expect(AlertLogic.durationSeconds(15)).toBe(15)
    expect(AlertLogic.durationSeconds(300)).toBe(300)
  })
})

describe('AlertTiming', () => {
  it('polling uses configured interval and does not overlap', () => {
    expect(AlertLogic.pollSeconds(null)).toBe(15)
    expect(AlertLogic.pollSeconds('1')).toBe(15)
    expect(AlertLogic.pollSeconds('30')).toBe(30)
    expect(AlertLogic.pollSeconds('60')).toBe(60)
    expect(AlertLogic.due(-1, 0, 15)).toBe(true)
    expect(AlertLogic.due(1000, 15999, 15)).toBe(false)
    expect(AlertLogic.due(1000, 16000, 15)).toBe(true)
    expect(AlertLogic.due(1000, 16000, 30)).toBe(false)
    expect(AlertLogic.backoffMs(1)).toBe(120000)
    expect(AlertLogic.backoffMs(5)).toBe(900000)
    expect(AlertLogic.rateLimited(new Error('History: HTTP 429'))).toBe(true)
    expect(AlertLogic.rateLimited(new Error('No compatible response'))).toBe(false)
  })
  it('preview mode preserves legacy setting and distinguishes fallback', () => {
    expect(AlertLogic.previewMode(null, true)).toBe(AlertLogic.LIVE)
    expect(AlertLogic.previewMode(null, false)).toBe(AlertLogic.TEXT)
    expect(AlertLogic.previewMode(AlertLogic.RECORDING, false)).toBe(AlertLogic.RECORDING)
    expect(AlertLogic.hasVideo(AlertLogic.RECORDING)).toBe(true)
    expect(AlertLogic.prefersRecording(AlertLogic.RECORDING)).toBe(true)
    expect(AlertLogic.prefersRecording(AlertLogic.LIVE)).toBe(false)
    expect(AlertLogic.hasVideo(AlertLogic.TEXT)).toBe(false)
  })
})

describe('AlertExtras', () => {
  it('quiet hours handle midnight and boundaries', () => {
    expect(AlertLogic.quiet(23 * 60, 22 * 60, 7 * 60)).toBe(true)
    expect(AlertLogic.quiet(6 * 60, 22 * 60, 7 * 60)).toBe(true)
    expect(AlertLogic.quiet(7 * 60, 22 * 60, 7 * 60)).toBe(false)
    expect(AlertLogic.quiet(12 * 60, 22 * 60, 7 * 60)).toBe(false)
    expect(AlertLogic.quiet(10 * 60, 9 * 60, 11 * 60)).toBe(true)
    expect(AlertLogic.quiet(11 * 60, 9 * 60, 11 * 60)).toBe(false)
    expect(AlertLogic.quiet(12 * 60, 0, 0)).toBe(true)
  })
  it('camera preferences separate panels and normalize name', () => {
    expect(AlertLogic.cameraKey('1', ' Front Door ')).toBe(AlertLogic.cameraKey('1', 'front door'))
    expect(AlertLogic.cameraKey('1', 'Front Door')).not.toBe(AlertLogic.cameraKey('2', 'Front Door'))
    expect(AlertLogic.panel('12:1700000000:front door:Doorbell pressed')).toBe('12')
    expect(AlertLogic.panel('test')).toBe('')
    expect(AlertLogic.cameraKey('1', 'Front Door').includes('Front Door')).toBe(false)
  })
})

describe('EventTimestamp', () => {
  const expected = Date.parse('2026-11-28T20:25:22Z')
  it('parses offset and naive with fraction', () => {
    expect(EventTimestamp.parse('2026-11-28T20:25:22.000000', 'UTC')).toBe(expected)
    expect(EventTimestamp.parse('2026-11-28T20:25:22Z', 'UTC')).toBe(expected)
    expect(EventTimestamp.parse('2026-11-28T15:25:22-05:00', 'UTC')).toBe(expected)
    expect(EventTimestamp.parse('2026-11-28 15:25:22-0500', 'UTC')).toBe(expected)
    expect(EventTimestamp.parse('2026-11-28T15:25:22', 'America/New_York')).toBe(expected)
    expect(EventTimestamp.format('2026-11-28T20:25:22.000000')).toBe('ISO without offset')
    expect(EventTimestamp.format('2026-11-28T15:25:22-05:00')).toBe('ISO with offset')
  })
  it('parses epoch and rejects bad values', () => {
    expect(EventTimestamp.parse(String(expected / 1000), 'UTC')).toBe(expected)
    expect(EventTimestamp.parse(String(expected), 'UTC')).toBe(expected)
    expect(EventTimestamp.parse(String(expected * 1000), 'UTC')).toBe(expected)
    expect(EventTimestamp.parse('', 'UTC')).toBe(-1)
    expect(EventTimestamp.parse('not a time', 'UTC')).toBe(-1)
    expect(EventTimestamp.parse('2026-11-01T01:30:00', 'America/New_York')).toBe(-1)
  })
  it('rejects times skipped by daylight saving', () => {
    expect(EventTimestamp.parse('2026-03-08T02:30:00', 'America/New_York')).toBe(-1)
  })
})

describe('Generic Recordings clip URL & retry validation', () => {
  it('accepts only clean default-port HTTPS clip URLs without credentials or fragments', () => {
    expect(trustedClipUrl('https://cdn.example.com/clip.mp4?sig=abc')).toBe('https://cdn.example.com/clip.mp4?sig=abc')
    expect(trustedClipUrl('http://cdn.example.com/clip.mp4')).toBeNull()
    expect(trustedClipUrl('https://cdn.example.com:8443/clip.mp4')).toBeNull()
    expect(trustedClipUrl('https://user:pw@cdn.example.com/clip.mp4')).toBeNull()
    expect(trustedClipUrl('https://cdn.example.com/clip.mp4#frag')).toBeNull()
  })

  it('retries only transient clip errors', () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    expect(retryableClipError(timeout)).toBe(true)
    expect(retryableClipError(new Error('Clip HTTP 503'))).toBe(true)
    expect(retryableClipError(new Error('Clip HTTP 403'))).toBe(false)
    expect(retryableClipError(new Error('Clip HTTP 429'))).toBe(false)
  })
})

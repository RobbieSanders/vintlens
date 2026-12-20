// Ports of the Android unit tests (SecurityPolicy, AlertWindow, AlertTiming, AlertExtras,
// EventTimestamp, EventClip, RecordingLoader, HistoryClipApi, RealtimeSubscriber).
import { describe, expect, it } from 'vitest'
import * as AlertLogic from '../src/main/core/alertLogic'
import { AlertWindow } from '../src/main/core/alertLogic'
import * as EventClip from '../src/main/core/eventClip'
import * as EventTimestamp from '../src/main/core/eventTimestamp'
import * as HistoryClipApi from '../src/main/core/historyClipApi'
import * as SecurityPolicy from '../src/main/core/securityPolicy'
import { activeFlag, crossSourceDuplicate, fresh, numericId, publishMillis } from '../src/main/realtime'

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

describe('EventClip', () => {
  it('recognizes authorization formats without values', () => {
    expect(EventClip.signatureShape('X-Amz-Credential=example&X-Amz-Signature=example')).toBe('S3 signature v4 fields')
    expect(EventClip.signatureShape('AWSAccessKeyId=example&Signature=example')).toBe('S3 signature v2 fields')
    expect(EventClip.signatureShape('abc.def.ghi')).toBe('Three-part token-shaped value')
    expect(EventClip.signatureShape('https://example.com/image.jpg')).toBe('URL without query')
  })
  it('accepts only allowed media origins', () => {
    expect(EventClip.thumbnailUrl('wasabi', 'https://s3.wasabisys.com/example/image.jpg')).not.toBeNull()
    expect(EventClip.thumbnailUrl('other', 'https://s3.wasabisys.com/example/image.jpg')).toBeNull()
    expect(EventClip.thumbnailUrl('wasabi', 'https://wasabisys.com.example.com/image.jpg')).toBeNull()
    expect(EventClip.trusted('https://s3.wasabisys.com/example/movie.mp4')).toBeNull()
    expect(EventClip.trusted('https://s3.wasabisys.com/example/image.jpg?X-Amz-Credential=test&X-Amz-Signature=test')).toBeNull()
    expect(EventClip.trusted('https://s3.wasabisys.com/example/movie.mp4?X-Amz-Credential=test&X-Amz-Signature=test')).not.toBeNull()
  })
  it('refuses non-default ports, credentials and fragments', () => {
    const signed = '?X-Amz-Credential=test&X-Amz-Signature=test'
    expect(EventClip.trusted('https://s3.wasabisys.com:8443/example/movie.mp4' + signed)).toBeNull()
    expect(EventClip.trusted('https://user:pw@s3.wasabisys.com/example/movie.mp4' + signed)).toBeNull()
    expect(EventClip.trusted('https://s3.wasabisys.com/example/movie.mp4' + signed + '#x')).toBeNull()
    expect(EventClip.trusted('http://www.vivintsky.com/clip.mp4')).toBeNull()
    expect(EventClip.trusted('https://evilvivint.com/clip.mp4')).toBeNull()
    expect(EventClip.trusted('https://media.vivint.com/clip')).not.toBeNull()
  })
})

describe('RecordingLoader', () => {
  it('retries transient only', () => {
    const timeout = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    expect(EventClip.retryable(timeout)).toBe(true)
    expect(EventClip.retryable(new Error('Clip gRPC: UNAVAILABLE'))).toBe(true)
    expect(EventClip.retryable(new Error('Clip HTTP 503 (no redirect or credential forwarding)'))).toBe(true)
    expect(EventClip.retryable(new Error('Clip HTTP 403 (no redirect or credential forwarding)'))).toBe(false)
    expect(EventClip.retryable(new Error('Clip gRPC: PERMISSION_DENIED'))).toBe(false)
    expect(EventClip.retryable(new Error('Camera authorization or privacy check failed'))).toBe(false)
    expect(EventClip.retryable(new Error('Clip HTTP 429 (no redirect or credential forwarding)'))).toBe(false)
  })
})

describe('HistoryClipApi', () => {
  it('request encodes history id', () => {
    const bytes = HistoryClipApi.request('event-id')
    expect(bytes[0]).toBe(10)
    expect(bytes[1]).toBe(8)
    expect(bytes.subarray(2).toString('utf8')).toBe('event-id')
    expect(HistoryClipApi.validId('../event')).toBe(false)
  })
  it('response reads clip field', () => {
    const url = 'https://s3.wasabisys.com/example/movie.mp4?X-Amz-Credential=test&X-Amz-Signature=test'
    const body = Buffer.from(url, 'utf8')
    const bytes = Buffer.concat([Buffer.from([0x0a, 0x00, 0x12, body.length]), body])
    expect(HistoryClipApi.response(bytes)).toBe(url)
  })
  it('refuses unknown media host', () => {
    const body = Buffer.from('https://example.com/movie.mp4', 'utf8')
    expect(() => HistoryClipApi.response(Buffer.concat([Buffer.from([0x12, body.length]), body]))).toThrow()
  })
})

describe('RealtimeSubscriber', () => {
  it('validates published times and flags', () => {
    expect(publishMillis('17959000000000000')).toBe(1795900000000)
    expect(publishMillis('invalid')).toBe(-1)
    expect(fresh(100000, 145000)).toBe(true)
    expect(fresh(100000, 145001)).toBe(false)
    expect(fresh(160000, 145000)).toBe(false)
    expect(activeFlag(true)).toBe(true)
    expect(activeFlag(1)).toBe(true)
    expect(activeFlag(false)).toBe(false)
    expect(activeFlag('0')).toBe(false)
    expect(activeFlag('arbitrary')).toBe(false)
    expect(numericId('12')).toBe(true)
    expect(numericId('../12')).toBe(false)
  })
  it('correlates only nearby cross-source times', () => {
    expect(crossSourceDuplicate(100000, 145000)).toBe(true)
    expect(crossSourceDuplicate(100000, 145001)).toBe(false)
    expect(crossSourceDuplicate(0, 10000)).toBe(false)
  })
})

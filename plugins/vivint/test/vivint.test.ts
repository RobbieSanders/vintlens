// Standalone unit tests for the free community Vivint plugin (moved out of core ArgusView).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as EventClip from '../src/eventClip.ts'
import * as HistoryClipApi from '../src/historyClipApi.ts'
import { isRefreshRejected } from '../src/index.ts'
import { activeFlag, crossSourceDuplicate, fresh, numericId, publishMillis } from '../src/realtime.ts'

describe('Vivint EventClip', () => {
  it('accepts only allowed media origins and refuses non-default ports/credentials', () => {
    const signed = '?X-Amz-Credential=test&X-Amz-Signature=test'
    assert.ok(EventClip.thumbnailUrl('wasabi', 'https://s3.wasabisys.com/example/image.jpg'))
    assert.equal(EventClip.thumbnailUrl('other', 'https://s3.wasabisys.com/example/image.jpg'), null)
    assert.ok(EventClip.trusted('https://s3.wasabisys.com/example/movie.mp4' + signed))
    assert.equal(EventClip.trusted('https://s3.wasabisys.com:8443/example/movie.mp4' + signed), null)
    assert.equal(EventClip.trusted('http://www.vivintsky.com/clip.mp4'), null)
    assert.ok(EventClip.trusted('https://media.vivint.com/clip'))
  })
})

describe('Vivint HistoryClipApi', () => {
  it('encodes history id and parses signed clip field', () => {
    const bytes = HistoryClipApi.request('event-id')
    assert.equal(bytes[0], 10)
    assert.equal(bytes[1], 8)
    assert.equal(bytes.subarray(2).toString('utf8'), 'event-id')
    assert.equal(HistoryClipApi.validId('../event'), false)

    const url = 'https://s3.wasabisys.com/example/movie.mp4?X-Amz-Credential=test&X-Amz-Signature=test'
    const body = Buffer.from(url, 'utf8')
    const resp = Buffer.concat([Buffer.from([0x0a, 0x00, 0x12, body.length]), body])
    assert.equal(HistoryClipApi.response(resp), url)
  })
})

describe('Vivint RealtimeSubscriber helpers', () => {
  it('validates published times, flags, and cross-source dedup', () => {
    assert.equal(publishMillis('17959000000000000'), 1795900000000)
    assert.equal(publishMillis('invalid'), -1)
    assert.equal(fresh(100000, 145000), true)
    assert.equal(fresh(100000, 145001), false)
    assert.equal(activeFlag(true), true)
    assert.equal(activeFlag('0'), false)
    assert.equal(numericId('12'), true)
    assert.equal(numericId('../12'), false)
    assert.equal(crossSourceDuplicate(100000, 145000), true)
    assert.equal(crossSourceDuplicate(100000, 145001), false)
  })
})

describe('Vivint refresh error classification', () => {
  it('only clears tokens on explicit auth rejection, preserving credentials on transient failures', () => {
    assert.equal(isRefreshRejected(new Error('Token exchange: HTTP 400 (invalid_grant).')), true)
    assert.equal(isRefreshRejected(new Error('Token exchange: HTTP 401 (unauthorized_client).')), true)
    assert.equal(isRefreshRejected(new Error('Full sign-in required.')), true)

    assert.equal(isRefreshRejected(new TypeError('fetch failed')), false)
    assert.equal(isRefreshRejected(new Error('The operation was aborted due to timeout')), false)
    assert.equal(isRefreshRejected(new Error('Token exchange: HTTP 503 (temporarily_unavailable).')), false)
    assert.equal(isRefreshRejected(new Error('Token exchange: HTTP 500 (server_error).')), false)
    assert.equal(isRefreshRejected(new Error('Token exchange: HTTP 429 (rate limited; stop and try later).')), false)
  })
})

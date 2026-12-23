// Standalone unit tests for the free community Vivint plugin (moved out of core ArgusView).
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as EventClip from '../src/eventClip.ts'
import * as HistoryClipApi from '../src/historyClipApi.ts'
import { ensureFreshTokens, isRefreshRejected } from '../src/index.ts'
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

  it('serializes concurrent 401 token refreshes so single-use refresh tokens are never burned twice', async () => {
    const bag: Record<string, string> = {
      access: 'old-access',
      refresh: 'refresh-v1',
      accessUntil: String(Date.now() + 300_000)
    }
    let cleared = false
    const secrets = {
      get: (k: string) => bag[k],
      getAll: () => ({ ...bag }),
      set: async (k: string, v: string) => { bag[k] = v },
      setMany: async (vals: Record<string, string>) => { Object.assign(bag, vals) },
      delete: async (k: string) => { delete bag[k] },
      clear: async () => { cleared = true; for (const k of Object.keys(bag)) delete bag[k] }
    }
    let renewCalls = 0
    const singleUseRenew = async (_access: string, refresh: string) => {
      renewCalls++
      await new Promise(r => setTimeout(r, 25))
      if (refresh !== 'refresh-v1') throw new Error('Token exchange: HTTP 400 (invalid_grant).')
      return { access: 'new-access', refresh: 'refresh-v2', accessUntil: Date.now() + 300_000 }
    }
    const [a, b, c] = await Promise.all([
      ensureFreshTokens('vivint-race-1', secrets, 'old-access', singleUseRenew),
      ensureFreshTokens('vivint-race-1', secrets, 'old-access', singleUseRenew),
      ensureFreshTokens('vivint-race-1', secrets, 'old-access', singleUseRenew)
    ])
    assert.equal(renewCalls, 1)
    assert.equal(cleared, false)
    assert.equal(a.access, 'new-access')
    assert.equal(b.access, 'new-access')
    assert.equal(c.access, 'new-access')
    assert.equal(bag.refresh, 'refresh-v2')
  })

  it('preserves saved refresh token when renew returns empty refresh_token', async () => {
    const bag: Record<string, string> = {
      access: 'a1',
      refresh: 'keep-me',
      accessUntil: '0'
    }
    const secrets = {
      get: (k: string) => bag[k],
      getAll: () => ({ ...bag }),
      set: async (k: string, v: string) => { bag[k] = v },
      setMany: async (vals: Record<string, string>) => { Object.assign(bag, vals) },
      delete: async (k: string) => { delete bag[k] },
      clear: async () => { for (const k of Object.keys(bag)) delete bag[k] }
    }
    const res = await ensureFreshTokens('vivint-empty-rt', secrets, undefined, async () => ({
      access: 'a2', refresh: '', accessUntil: Date.now() + 300_000
    }))
    assert.equal(res.access, 'a2')
    assert.equal(res.refresh, 'keep-me')
    assert.equal(bag.refresh, 'keep-me')
  })

  it('skips 64-bit 10-byte Protobuf varints in HistoryClipApi response', () => {
    const url = 'https://s3.wasabisys.com/example/movie.mp4?X-Amz-Credential=test&X-Amz-Signature=test'
    const body = Buffer.from(url, 'utf8')
    // Field 3 (tag 0x18, wire 0): 10-byte two's-complement negative int64 (-1), followed by field 2 (tag 0x12) URL
    const negOne64 = Buffer.from([0x18, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01])
    const resp = Buffer.concat([negOne64, Buffer.from([0x12, body.length]), body])
    assert.equal(HistoryClipApi.response(resp), url)
  })
})

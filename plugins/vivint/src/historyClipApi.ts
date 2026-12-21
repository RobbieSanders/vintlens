// Port of HistoryClipApi: unary gRPC beam.Beam/GetLegacyHistoryClipURL with a hand-encoded
// request (wire schema from the public vivintpy proto/vivintpy/proto/beam.proto).
import * as grpc from '@grpc/grpc-js'
import { trusted } from './eventClip'

const MAX_RESPONSE = 65536
const METHOD = '/beam.Beam/GetLegacyHistoryClipURL'

export function validId(id: string | null | undefined): boolean {
  return id != null && /^[A-Za-z0-9_-]{1,128}$/.test(id)
}

function varint(value: number): number[] {
  const out: number[] = []
  while (value > 0x7f) { out.push((value & 0x7f) | 0x80); value >>>= 7 }
  out.push(value)
  return out
}

export function request(historyId: string): Buffer {
  if (!validId(historyId)) throw new Error('History identifier unavailable')
  const bytes = Buffer.from(historyId, 'utf8')
  return Buffer.from([0x0a, ...varint(bytes.length), ...bytes])
}

function readVarint(bytes: Buffer, state: { pos: number }): number {
  let result = 0, shift = 0
  for (;;) {
    if (state.pos >= bytes.length || shift > 49) throw new Error('Invalid clip service response')
    const b = bytes[state.pos++]
    result += (b & 0x7f) * 2 ** shift
    if (!(b & 0x80)) return result
    shift += 7
  }
}

export function response(bytes: Buffer | null): string {
  if (!bytes || bytes.length > MAX_RESPONSE) throw new Error('Invalid clip service response')
  const state = { pos: 0 }
  let url = ''
  while (state.pos < bytes.length) {
    const tag = readVarint(bytes, state)
    if (tag === 0) break
    const wire = tag & 7
    if (wire === 0) readVarint(bytes, state)
    else if (wire === 1) state.pos += 8
    else if (wire === 5) state.pos += 4
    else if (wire === 2) {
      const length = readVarint(bytes, state)
      if (state.pos + length > bytes.length) throw new Error('Invalid clip service response')
      const field = bytes.subarray(state.pos, state.pos + length)
      state.pos += length
      if (tag === 18) {
        const text = new TextDecoder('utf-8', { fatal: true })
        try { url = text.decode(field) } catch { throw new Error('Invalid clip service response') }
      }
    } else throw new Error('Invalid clip service response')
    if (state.pos > bytes.length) throw new Error('Invalid clip service response')
  }
  if (trusted(url) === null) throw new Error(url === '' ? 'Clip service returned no URL' : 'Clip service returned unsupported URL')
  return url
}

let client: grpc.Client | null = null
function channel(): grpc.Client {
  if (!client) {
    client = new grpc.Client('grpc.vivintsky.com:50051', grpc.credentials.createSsl(), {
      'grpc.max_receive_message_length': MAX_RESPONSE,
      'grpc.client_idle_timeout_ms': 60000
    })
  }
  return client
}

export function resolve(accessToken: string | null, historyId: string): Promise<string> {
  if (!accessToken) return Promise.reject(new Error('Vivint session unavailable'))
  const payload = request(historyId)
  return new Promise((resolvePromise, reject) => {
    const metadata = new grpc.Metadata()
    metadata.set('token', accessToken)
    channel().makeUnaryRequest(METHOD, (b: Buffer) => b, (b: Buffer) => {
      if (b.length > MAX_RESPONSE) throw new Error('Clip response too large')
      return b
    }, payload, metadata, { deadline: Date.now() + 15000 }, (error, value) => {
      if (error) {
        const name = grpc.status[error.code ?? grpc.status.UNKNOWN] ?? 'UNKNOWN'
        reject(new Error('Clip gRPC: ' + name))
        return
      }
      try { resolvePromise(response(value ?? null)) } catch (e) { reject(e) }
    })
  })
}

export function closeChannel(): void {
  client?.close()
  client = null
}

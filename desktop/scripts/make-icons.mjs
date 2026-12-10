// Rasterizes the VintLens camera mark (android-tv ic_security.xml) into PNG/ICO assets
// without external image tooling.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'

const out = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources')
mkdirSync(out, { recursive: true })

function quad(points, from, control, to, steps = 8) {
  for (let i = 1; i <= steps; i++) {
    const t = i / steps, u = 1 - t
    points.push([u * u * from[0] + 2 * u * t * control[0] + t * t * to[0], u * u * from[1] + 2 * u * t * control[1] + t * t * to[1]])
  }
}
// Camera body path from the Android vector drawable (48x48 viewport).
const body = [[8, 12], [30, 12]]
quad(body, [30, 12], [34, 12], [34, 16])
body.push([34, 20], [43, 15], [43, 33], [34, 28], [34, 32])
quad(body, [34, 32], [34, 36], [30, 36])
body.push([8, 36])
quad(body, [8, 36], [4, 36], [4, 32])
body.push([4, 16])
quad(body, [4, 16], [4, 12], [8, 12])

function inside(poly, x, y) {
  let hit = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j]
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}
function roundedSquare(x, y, radius) {
  const cx = Math.min(Math.max(x, radius), 48 - radius), cy = Math.min(Math.max(y, radius), 48 - radius)
  return (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius
}
// Returns RGBA for a point in 48x48 space; background tile only when `tile` is true.
function shade(x, y, tile) {
  const lens = (x - 19) ** 2 + (y - 24) ** 2
  if (lens <= 9) return [255, 255, 255, 255]
  if (lens <= 49) return [24, 36, 50, 255]
  if (inside(body, x, y)) return [255, 255, 255, 255]
  if (tile && roundedSquare(x, y, 10)) {
    const t = (x + y) / 96
    return [Math.round(0x21 + (0x0b - 0x21) * t), Math.round(0x36 + (0x14 - 0x36) * t), Math.round(0x48 + (0x20 - 0x48) * t), 255]
  }
  return [0, 0, 0, 0]
}
function render(size, tile) {
  const samples = 4, data = Buffer.alloc(size * size * 4)
  const scale = 48 / size
  for (let py = 0; py < size; py++) for (let px = 0; px < size; px++) {
    let r = 0, g = 0, b = 0, a = 0
    for (let sy = 0; sy < samples; sy++) for (let sx = 0; sx < samples; sx++) {
      const [cr, cg, cb, ca] = shade((px + (sx + 0.5) / samples) * scale, (py + (sy + 0.5) / samples) * scale, tile)
      r += cr * ca; g += cg * ca; b += cb * ca; a += ca
    }
    const i = (py * size + px) * 4
    data[i] = a ? Math.round(r / a) : 0
    data[i + 1] = a ? Math.round(g / a) : 0
    data[i + 2] = a ? Math.round(b / a) : 0
    data[i + 3] = Math.round(a / (samples * samples))
  }
  return data
}
function chunk(type, body) {
  const length = Buffer.alloc(4); length.writeUInt32BE(body.length)
  const name = Buffer.from(type, 'ascii')
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([name, body])) >>> 0)
  return Buffer.concat([length, name, body, crc])
}
function png(size, tile) {
  const rgba = render(size, tile), rows = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) { rows[y * (size * 4 + 1)] = 0; rgba.copy(rows, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4) }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
function ico(sizes) {
  const images = sizes.map(size => png(size, true))
  const header = Buffer.alloc(6 + 16 * sizes.length)
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4)
  let offset = header.length
  sizes.forEach((size, i) => {
    const entry = 6 + i * 16
    header[entry] = size >= 256 ? 0 : size; header[entry + 1] = size >= 256 ? 0 : size
    header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6)
    header.writeUInt32LE(images[i].length, entry + 8); header.writeUInt32LE(offset, entry + 12)
    offset += images[i].length
  })
  return Buffer.concat([header, ...images])
}
writeFileSync(join(out, 'icon.png'), png(512, true))
writeFileSync(join(out, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256]))
writeFileSync(join(out, 'tray.png'), png(32, true))
writeFileSync(join(out, 'mark.png'), png(128, false))
console.log('[vintlens] Icons generated')

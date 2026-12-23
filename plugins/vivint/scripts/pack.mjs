// Packs plugins/vivint/dist/ into a double-clickable vivint.avplugin (standard ZIP archive)
// using zero external dependencies. Safe to load via ArgusView's extractZipSafely().
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateRawSync } from 'node:zlib'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = resolve(__dirname, '..')
const distDir = join(root, 'dist')

// Build fresh bundle first.
execFileSync(process.execPath, [join(__dirname, 'build.mjs')], { stdio: 'inherit' })

// Standard CRC-32 table for ZIP headers.
const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  crcTable[n] = c >>> 0
}
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function createZip(files) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const compressed = deflateRawSync(data, { level: 9 })
    const crc = crc32(data)

    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0) // Local file header signature
    local.writeUInt16LE(20, 4)         // Version needed (2.0)
    local.writeUInt16LE(0x0800, 6)     // UTF-8 filename flag
    local.writeUInt16LE(8, 8)          // Compression method: DEFLATE
    local.writeUInt16LE(0, 10)         // Mod time (00:00:00)
    local.writeUInt16LE(0x0021, 12)    // Mod date (1980-01-01, valid DOS date)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)         // Extra length
    nameBuf.copy(local, 30)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0) // Central directory signature
    central.writeUInt16LE(20, 4)         // Version made by
    central.writeUInt16LE(20, 6)         // Version needed
    central.writeUInt16LE(0x0800, 8)     // UTF-8 flag
    central.writeUInt16LE(8, 10)         // DEFLATE
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x0021, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)

    localParts.push(local, compressed)
    centralParts.push(central)
    offset += local.length + compressed.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(files.length, 8)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

const include = ['manifest.json', 'index.cjs', 'LICENSE-VIVINTPY.txt']
const entries = include.map(name => {
  const full = join(distDir, name)
  if (!existsSync(full)) throw new Error(`Missing built plugin file: ${full}`)
  return { name, data: readFileSync(full) }
})

const releaseDir = join(root, 'release')
mkdirSync(releaseDir, { recursive: true })
const outFile = join(releaseDir, 'vivint.avplugin')
const archive = createZip(entries)
writeFileSync(outFile, archive)
console.log(`Packed ${outFile} (${(archive.length / 1024).toFixed(1)} KB)`)

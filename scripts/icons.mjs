import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'

const directory = new URL('../public/icons/', import.meta.url)
mkdirSync(directory, { recursive: true })
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value & 1 ? 0xedb88320 : 0) ^ (value >>> 1)
  return value >>> 0
})
function chunk(type, data) {
  const bytes = Buffer.concat([Buffer.from(type), data])
  let crc = 0xffffffff
  for (const value of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ value) & 255]
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return Buffer.concat([length, bytes, checksum])
}
const path = [[.235,.52], [.371,.52], [.453,.37], [.531,.631], [.61,.474], [.765,.474]]
function distance(x, y, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay
  const progress = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)))
  return Math.hypot(x - ax - dx * progress, y - ay - dy * progress)
}
function draw(size, filename) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 2
  const pixels = Buffer.alloc(size * (size * 3 + 1))
  const stride = 1 + size * 3
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const px = (x + .5) / size, py = (y + .5) / size
    const d = Math.min(...path.slice(1).map((point, index) => distance(px, py, path[index], point)))
    const mark = Math.min(1, Math.max(0, size * (.042 - d) + .5))
    const ambient = Math.max(0, .72 - Math.hypot(px - .54, py - .52))
    const base = [16 + 34 * ambient, 18 + 13 * ambient, 22 + 6 * ambient]
    const orange = [255, 126 + 38 * (1 - px), 47 + 23 * (1 - py)]
    for (let c = 0; c < 3; c++) pixels[y * stride + 1 + x * 3 + c] = Math.round(base[c] + (orange[c] - base[c]) * mark)
  }
  writeFileSync(new URL(filename, directory), Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(pixels, { level: 9 })), chunk('IEND', Buffer.alloc(0))]))
}
draw(180, 'apple-touch-icon.png')
draw(192, 'icon-192.png')
draw(512, 'icon-512.png')

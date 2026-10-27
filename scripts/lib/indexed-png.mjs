// Indexed (colour type 3) PNG writing and median-cut palette reduction.
//
// The room art ships as an INDEXED png: a 1508x1126 room with a 64-colour
// palette costs ~120 KB, while the same pixels as RGBA8 cost ~2 MB, and
// public/ has a hard size budget (scripts/check-assets.mjs). The palette
// reduction is deterministic — the same input always produces the same
// bytes — so a redrawn room is reproducible.
//
// Copied out of scripts/generate-rooms.mjs (which keeps its own inline
// copy) so the AI room pipeline can share it without either script
// importing the other's internals.

import { deflateSync } from 'node:zlib'

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/**
 * Write indexed pixels (one palette index per pixel) as a PNG buffer.
 * `palette` is an array of [r, g, b]; `indices` is width*height bytes.
 */
export function encodeIndexedPng({ width, height, indices, palette }) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8   // bit depth
  ihdr[9] = 3   // colour type: indexed
  const plte = Buffer.alloc(palette.length * 3)
  palette.forEach((c, i) => {
    plte[i * 3] = c[0]
    plte[i * 3 + 1] = c[1]
    plte[i * 3 + 2] = c[2]
  })
  const raw = Buffer.alloc((width + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0   // filter: none
    indices.copy(raw, y * (width + 1) + 1, y * width, (y + 1) * width)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** The distinct colours of an image, sorted, so the run is deterministic. */
export function uniqueColours(image) {
  const seen = new Set()
  for (let i = 0; i < image.rgba.length; i += 4) {
    seen.add((image.rgba[i] << 16) | (image.rgba[i + 1] << 8) | image.rgba[i + 2])
  }
  return [...seen]
    .sort((a, b) => a - b)
    .map(k => [(k >> 16) & 255, (k >> 8) & 255, k & 255])
}

function channelRange(list, ch) {
  let lo = 255, hi = 0
  for (const c of list) {
    if (c[ch] < lo) lo = c[ch]
    if (c[ch] > hi) hi = c[ch]
  }
  return [lo, hi]
}

function boxVolume(box) {
  const [r0, r1] = channelRange(box, 0)
  const [g0, g1] = channelRange(box, 1)
  const [b0, b1] = channelRange(box, 2)
  return (r1 - r0) + (g1 - g0) + (b1 - b0)
}

/** Median cut over a list of [r,g,b] colours. */
export function medianCut(colors, maxColors) {
  let boxes = [colors]
  while (boxes.length < maxColors) {
    boxes.sort((a, b) => boxVolume(b) - boxVolume(a))
    const box = boxes.shift()
    if (!box || box.length < 2) {
      if (box) boxes.push(box)
      break
    }
    const [r0, r1] = channelRange(box, 0)
    const [g0, g1] = channelRange(box, 1)
    const [b0, b1] = channelRange(box, 2)
    const rl = (r1 - r0) * 2, gl = (g1 - g0) * 4, bl = b1 - b0
    const axis = rl >= gl && rl >= bl ? 0 : gl >= bl ? 1 : 2
    box.sort((a, b) => a[axis] - b[axis] || a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    const mid = box.length >> 1
    boxes.push(box.slice(0, mid), box.slice(mid))
  }
  return boxes.map(box => {
    let r = 0, g = 0, b = 0
    for (const c of box) { r += c[0]; g += c[1]; b += c[2] }
    const n = box.length || 1
    return [Math.round(r / n), Math.round(g / n), Math.round(b / n)]
  })
}

/** Nearest palette entry, weighted like the eye sees colour. */
export function nearest(palette, r, g, b) {
  let best = 0, bestDist = Infinity
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i]
    const dr = p[0] - r, dg = p[1] - g, db = p[2] - b
    const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11
    if (d < bestDist) { bestDist = d; best = i }
  }
  return best
}

/**
 * Reduce an image to `paletteSize` colours:
 * { width, height, indices, palette, weights }.
 * `weights` counts the pixels behind each palette entry.
 */
export function reduceToPalette(image, paletteSize) {
  const { width, height, rgba } = image
  const colours = uniqueColours(image)
  const palette = medianCut(colours, paletteSize)
  const indexOf = new Map()
  colours.forEach(c => {
    indexOf.set((c[0] << 16) | (c[1] << 8) | c[2], nearest(palette, c[0], c[1], c[2]))
  })
  const weights = new Array(palette.length).fill(0)
  const indices = Buffer.alloc(width * height)
  for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
    const index = indexOf.get((rgba[i] << 16) | (rgba[i + 1] << 8) | rgba[i + 2])
    indices[p] = index
    weights[index]++
  }
  return { width, height, indices, palette, weights }
}

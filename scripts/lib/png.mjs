// Pure-JS PNG read/write (RGBA8, non-interlaced) — no native deps.
// Write side mirrors scripts/generate-icons.mjs; the read side decodes
// what the pixel-art generators produced so assets can be recoloured or
// resampled without Pillow / sharp.

import { inflateSync, deflateSync } from 'node:zlib'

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

/** Encode RGBA pixels (8-bit, colour type 6) as a PNG buffer. */
export function encodePng({ width, height, rgba }) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** Decode a PNG buffer into { width, height, rgba } (RGBA8). */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG')
  let pos = 8
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0
  const idat = []
  let palette = null, trns = null
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
      interlace = data[12]
    } else if (type === 'PLTE') palette = Buffer.from(data)
    else if (type === 'tRNS') trns = Buffer.from(data)
    else if (type === 'IDAT') idat.push(Buffer.from(data))
    else if (type === 'IEND') break
    pos += 12 + len
  }
  if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`)
  if (interlace !== 0) throw new Error('interlaced PNG not supported')

  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[colorType]
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const out = Buffer.alloc(stride * height)
  let rp = 0
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++]
    const line = raw.subarray(rp, rp + stride)
    rp += stride
    const cur = out.subarray(y * stride, (y + 1) * stride)
    const prev = y > 0 ? out.subarray((y - 1) * stride, y * stride) : null
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? cur[i - channels] : 0
      const b = prev ? prev[i] : 0
      const c = prev && i >= channels ? prev[i - channels] : 0
      const x = line[i]
      let v
      switch (filter) {
        case 0: v = x; break
        case 1: v = x + a; break
        case 2: v = x + b; break
        case 3: v = x + ((a + b) >> 1); break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          break
        }
        default: throw new Error(`bad filter ${filter}`)
      }
      cur[i] = v & 0xff
    }
  }

  // Normalise to RGBA
  const rgba = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    let r, g, b, a = 255
    if (colorType === 6) { r = out[i * 4]; g = out[i * 4 + 1]; b = out[i * 4 + 2]; a = out[i * 4 + 3] }
    else if (colorType === 2) { r = out[i * 3]; g = out[i * 3 + 1]; b = out[i * 3 + 2] }
    else if (colorType === 0) { r = g = b = out[i] }
    else if (colorType === 4) { r = g = b = out[i * 2]; a = out[i * 2 + 1] }
    else if (colorType === 3) {
      const idx = out[i]
      r = palette[idx * 3]; g = palette[idx * 3 + 1]; b = palette[idx * 3 + 2]
      if (trns && idx < trns.length) a = trns[idx]
    }
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b; rgba[i * 4 + 3] = a
  }
  return { width, height, rgba }
}

// ---------------------------------------------------------------------------
// Resampling — the AI room pipeline gets its art from an image model, which
// returns whatever size the model felt like. These helpers bring that back to
// the room canvas (1508x1126) without pulling in sharp / Pillow.
// ---------------------------------------------------------------------------

/** Crop a rectangle out of an image (no interpolation). */
export function crop({ width, height, rgba }, x, y, w, h) {
  const out = Buffer.alloc(w * h * 4)
  for (let j = 0; j < h; j++) {
    const src = ((y + j) * width + x) * 4
    rgba.copy(out, j * w * 4, src, src + w * 4)
  }
  return { width: w, height: h, rgba: out }
}

/**
 * Resample an image to w x h. Every destination pixel is the alpha-weighted
 * average of the source pixels it covers (a box filter) — for pixel art this
 * keeps the chunky grain far better than a naive nearest-neighbour drop, and
 * it never invents colours the model did not draw.
 */
export function resize({ width, height, rgba }, w, h) {
  if (width === w && height === h) return { width, height, rgba: Buffer.from(rgba) }
  const out = Buffer.alloc(w * h * 4)
  const xRatio = width / w
  const yRatio = height / h
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * yRatio)
    const y1 = Math.min(height, Math.max(y0 + 1, Math.ceil((y + 1) * yRatio)))
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * xRatio)
      const x1 = Math.min(width, Math.max(x0 + 1, Math.ceil((x + 1) * xRatio)))
      let r = 0, g = 0, b = 0, a = 0, n = 0
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * width + sx) * 4
          const alpha = rgba[i + 3] / 255
          r += rgba[i] * alpha
          g += rgba[i + 1] * alpha
          b += rgba[i + 2] * alpha
          a += rgba[i + 3]
          n++
        }
      }
      const o = (y * w + x) * 4
      const weight = a / 255
      if (weight > 0) {
        out[o] = Math.round(r / weight)
        out[o + 1] = Math.round(g / weight)
        out[o + 2] = Math.round(b / weight)
      }
      out[o + 3] = Math.round(a / n)
    }
  }
  return { width: w, height: h, rgba: out }
}

/**
 * Fill a w x h canvas from an image of any size: crop the source to the
 * target's aspect ratio (centre crop) and resample it to fit.
 */
export function coverResize(image, w, h) {
  const targetRatio = w / h
  const sourceRatio = image.width / image.height
  let cropped = image
  if (sourceRatio > targetRatio) {
    // too wide — trim the sides
    const newWidth = Math.round(image.height * targetRatio)
    const x = Math.round((image.width - newWidth) / 2)
    cropped = crop(image, x, 0, newWidth, image.height)
  } else if (sourceRatio < targetRatio) {
    // too tall — trim the top and bottom (the ceiling goes first)
    const newHeight = Math.round(image.width / targetRatio)
    const y = Math.round((image.height - newHeight) / 2)
    cropped = crop(image, 0, y, image.width, newHeight)
  }
  return resize(cropped, w, h)
}

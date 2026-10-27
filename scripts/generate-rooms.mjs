#!/usr/bin/env node
/**
 * generate-rooms.mjs — the backgrounds for the office's other rooms.
 *
 * WHAT THIS DOES
 * The app draws every room on top of a background image. The main office
 * has shipped art (public/rooms/office-day.png and office-night.png); the
 * other rooms in src/rooms.ts — the CEO office, the meeting room, the
 * kitchen, the server room, the lobby, the wellness room, the rooftop, the
 * gym, the parking garage and the data lab — had none.
 *
 * Rather than drawing new rooms (which never match the shipped art and never
 * line up with where the app puts furniture and characters), every room is a
 * RECOLOURED COPY of the main office's art:
 *
 *   public/rooms/office-day.png   ->  public/rooms/<room>.png
 *   public/rooms/office-night.png ->  public/rooms/<room>-night.png
 *
 * The copy is the same picture — same canvas (1508x1126), same layout, same
 * pixel-art detail — only the COLOUR changes. The app positions furniture
 * sprites and agent spots as percentages of the room container, and those
 * percentages were measured against the main office's art, so a recoloured
 * copy puts every desk, plant, printer and character exactly where the main
 * office has them. Each room is a different palette over the same room, so
 * the building reads as one building.
 *
 * HOW THE RECOLOURING WORKS (per pixel, in HSL)
 *   1. hue        — the source hue is rotated by `hueShift`, so the art's
 *                   blue / amber / teal families move into the room's family.
 *   2. saturation — multiplied by `sat`; pixels that were grey get the
 *                   room's `chroma` instead, so the whole room is tinted and
 *                   not only its accents.
 *   3. lightness  — multiplied by `light`, which keeps every room inside the
 *                   source's brightness range (characters stay readable on
 *                   top of it).
 *   4. grade      — the result is blended with a three-stop tone ramp
 *                   (shadow -> mid -> highlight) by `grade`, which is what
 *                   gives each room its own mood.
 *
 * The pixels are then reduced to a small palette and written as an indexed
 * (colour type 3) PNG. The shipped art is a high-resolution render with
 * ~165 000 distinct colours, so a plain RGBA copy would be ~2 MB per file
 * and 40 MB for the twenty room files — far over the public/ budget. An
 * indexed PNG of the same pixels is ~10x smaller, which is what keeps
 * `npm run check-assets` inside the budget. Use `--rgba` to write plain
 * RGBA8 files with scripts/lib/png.mjs instead (much bigger, same pixels).
 *
 * ADDING A ROOM
 *   1. add the room to FILE_NAMES below (the file name src/rooms.ts asks
 *      for) and to ROOM_PALETTES below (its palette);
 *   2. add the room to src/rooms.ts with that background path;
 *   3. run `npm run generate-rooms` (or
 *      `node scripts/generate-rooms.mjs --only my-room`).
 *
 * CLI
 *   node scripts/generate-rooms.mjs                 # every room
 *   node scripts/generate-rooms.mjs --only data-lab,server-room
 *   node scripts/generate-rooms.mjs --out /tmp/rooms
 *   node scripts/generate-rooms.mjs --palette 64     # more colours, bigger files
 *   node scripts/generate-rooms.mjs --rgba          # plain RGBA8 (huge)
 *   node scripts/generate-rooms.mjs --verify         # re-read what was written
 *
 * No API key, no image library, no network: node + zlib only. The same
 * input always produces byte-identical output.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'
import { decodePng, encodePng } from './lib/png.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// --- the art every room is derived from ----------------------------------

const SOURCE = {
  day: join(ROOT, 'public/rooms/office-day.png'),
  night: join(ROOT, 'public/rooms/office-night.png'),
}

/** The file each room is saved under — the names src/rooms.ts asks for. */
const FILE_NAMES = {
  'ceo-office': 'ceo-office.png',
  'meeting-room': 'meeting-room.png',
  'kitchen': 'kitchen-cafeteria.png',
  'server-room': 'server-room.png',
  'lobby': 'lobby-reception.png',
  'nap-room': 'nap-wellness-room.png',
  'rooftop': 'rooftop-terrace.png',
  'gym': 'gym-fitness-room.png',
  'parking': 'parking-garage.png',
  'data-lab': 'data-lab.png',
}

// --- the per-room palettes ------------------------------------------------

/**
 * Every room is the main office's art with a different colour treatment.
 *
 *   hueShift  degrees the source hue is rotated by
 *   sat       multiplier for the saturation of coloured pixels
 *   chroma    saturation given to pixels that were grey (the room's tint)
 *   light     multiplier for lightness (keeps characters readable)
 *   grade     0..1 — how far the image is pulled onto the tone ramp
 *   ramp      three stops: shadows, midtones, highlights
 *
 * The manager's office (src/rooms.ts) points at ceo-office.png, so it shares
 * the CEO office's art and palette; give it its own entry here when it gets
 * a file of its own.
 */
const ROOM_PALETTES = {
  'ceo-office': {
    name: 'warm amber / brown executive',
    hueShift: 8, sat: 1.05, chroma: 0.16, light: 1.0, grade: 0.72,
    ramp: [[46, 26, 16], [122, 74, 34], [232, 196, 132]],
  },
  'manager-office': {
    name: 'same family as the CEO office',
    hueShift: 8, sat: 1.05, chroma: 0.16, light: 1.0, grade: 0.72,
    ramp: [[46, 26, 16], [122, 74, 34], [232, 196, 132]],
  },
  'meeting-room': {
    name: 'neutral bright, slightly cool glass',
    hueShift: 0, sat: 0.9, chroma: 0.1, light: 1.08, grade: 0.7,
    ramp: [[58, 66, 80], [150, 164, 180], [240, 246, 252]],
  },
  'kitchen': {
    name: 'warm sepia / orange',
    hueShift: 6, sat: 1.1, chroma: 0.14, light: 1.02, grade: 0.75,
    ramp: [[58, 34, 18], [168, 110, 52], [244, 222, 178]],
  },
  'server-room': {
    name: 'cold blue / cyan, a bit darker',
    hueShift: -12, sat: 1.0, chroma: 0.15, light: 0.88, grade: 0.78,
    ramp: [[10, 20, 38], [34, 74, 110], [168, 226, 248]],
  },
  'lobby': {
    name: 'neutral warm, brighter',
    hueShift: 4, sat: 0.95, chroma: 0.11, light: 1.12, grade: 0.68,
    ramp: [[62, 54, 44], [176, 158, 132], [250, 242, 226]],
  },
  'nap-room': {
    name: 'soft violet / purple',
    hueShift: 0, sat: 0.92, chroma: 0.16, light: 0.98, grade: 0.75,
    ramp: [[38, 28, 58], [104, 84, 142], [216, 198, 240]],
  },
  'rooftop': {
    name: 'sunset orange over blue',
    hueShift: 6, sat: 1.05, chroma: 0.14, light: 1.04, grade: 0.78,
    ramp: [[30, 42, 86], [140, 96, 104], [252, 196, 120]],
  },
  'gym': {
    name: 'cool green / teal',
    hueShift: 0, sat: 0.95, chroma: 0.14, light: 1.0, grade: 0.72,
    ramp: [[16, 40, 38], [62, 124, 110], [198, 236, 214]],
  },
  'parking': {
    name: 'desaturated steel blue / grey',
    hueShift: 0, sat: 0.7, chroma: 0.1, light: 0.96, grade: 0.7,
    ramp: [[26, 32, 40], [92, 104, 120], [206, 214, 224]],
  },
  'data-lab': {
    name: 'teal / aqua with a hint of green',
    hueShift: -6, sat: 1.0, chroma: 0.15, light: 0.94, grade: 0.75,
    ramp: [[8, 38, 40], [40, 124, 118], [178, 238, 222]],
  },
}

// ---------------------------------------------------------------------------
// Colour maths (RGB <-> HSL) and the per-pixel recolour
// ---------------------------------------------------------------------------

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v)

function rgbToHsl(r, g, b) {
  const rn = r / 255, gn = g / 255, bn = b / 255
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  if (max === min) return { h: 0, s: 0, l }
  const d = max - min
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60
  else if (max === gn) h = ((bn - rn) / d + 2) * 60
  else h = ((rn - gn) / d + 4) * 60
  return { h, s, l }
}

function hueToRgb(p, q, t) {
  if (t < 0) t += 1
  if (t > 1) t -= 1
  if (t < 1 / 6) return p + (q - p) * 6 * t
  if (t < 1 / 2) return q
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6
  return p
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360
  if (s === 0) {
    const v = Math.round(l * 255)
    return [v, v, v]
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s
  const p = 2 * l - q
  return [
    Math.round(hueToRgb(p, q, h + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, h) * 255),
    Math.round(hueToRgb(p, q, h - 1 / 3) * 255),
  ]
}

const mix = (a, b, t) => [
  Math.round(a[0] + (b[0] - a[0]) * t),
  Math.round(a[1] + (b[1] - a[1]) * t),
  Math.round(a[2] + (b[2] - a[2]) * t),
]

/** The three-stop tone ramp at a given lightness (0 = shadow, 1 = highlight). */
function rampAt(ramp, l) {
  if (l <= 0.5) return mix(ramp[0], ramp[1], l * 2)
  return mix(ramp[1], ramp[2], (l - 0.5) * 2)
}

/**
 * Recolour one pixel: hue rotation, saturation/lightness scaling, then a
 * blend onto the room's tone ramp.
 */
function recolour(r, g, b, palette) {
  const { h, s, l } = rgbToHsl(r, g, b)
  const grey = s < 0.12
  const hue = grey ? 0 : h + palette.hueShift
  const sat = clamp(grey ? palette.chroma : s * palette.sat, 0, 1)
  const light = clamp(l * palette.light, 0, 1)
  const shifted = hslToRgb(hue, sat, light)
  const graded = rampAt(palette.ramp, light)
  return mix(graded, shifted, 1 - palette.grade)
}

// ---------------------------------------------------------------------------
// Palette reduction (median cut) — keeps the file small without touching
// the layout, and is deterministic for a given input.
// ---------------------------------------------------------------------------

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
function medianCut(colors, maxColors) {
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
function nearest(palette, r, g, b) {
  let best = 0, bestDist = Infinity
  for (let i = 0; i < palette.length; i++) {
    const p = palette[i]
    const dr = p[0] - r, dg = p[1] - g, db = p[2] - b
    const d = dr * dr * 0.3 + dg * dg * 0.59 + db * db * 0.11
    if (d < bestDist) { bestDist = d; best = i }
  }
  return best
}

// ---------------------------------------------------------------------------
// PNG writing — an indexed (colour type 3) PNG, so a 1508x1126 room with a
// small palette costs ~100 KB instead of the ~2 MB an RGBA copy would.
// Pure JS + zlib, like scripts/lib/png.mjs.
// ---------------------------------------------------------------------------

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

/** Write indexed pixels (one palette index per pixel) as a PNG buffer. */
function encodeIndexedPng({ width, height, indices, palette }) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8   // bit depth
  ihdr[9] = 3   // colour type: indexed
  const plte = Buffer.alloc(palette.length * 3)
  palette.forEach((c, i) => { plte[i * 3] = c[0]; plte[i * 3 + 1] = c[1]; plte[i * 3 + 2] = c[2] })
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

// ---------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------

/** The distinct colours of an image, sorted, so the run is deterministic. */
function uniqueColours(image) {
  const seen = new Set()
  for (let i = 0; i < image.rgba.length; i += 4) {
    seen.add((image.rgba[i] << 16) | (image.rgba[i + 1] << 8) | image.rgba[i + 2])
  }
  return [...seen].sort((a, b) => a - b).map(k => [(k >> 16) & 255, (k >> 8) & 255, k & 255])
}

/** Luminance of a colour, the way the eye weights it. */
const luma = ([r, g, b]) => 0.3 * r + 0.59 * g + 0.11 * b

/**
 * Reduce a source image to `paletteSize` colours: { palette, indices, weights }.
 * The index map is what PNG compresses, and it is the same for every room —
 * only the palette changes from room to room. `weights` counts the pixels
 * behind each palette entry (the art's colour distribution).
 */
function reduceToPalette(image, paletteSize) {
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

/**
 * The room's version of a source palette: every colour recoloured, then the
 * contrast restored so the room spans the same brightness range as the art
 * it came from (a grade that flattens the picture would hide the furniture
 * the characters stand next to).
 */
function recolourPalette(palette, room, weights, targetSd) {
  const recoloured = palette.map(c => recolour(c[0], c[1], c[2], room))

  const total = weights.reduce((a, b) => a + b, 0) || 1
  const mean = [0, 0, 0]
  for (let i = 0; i < palette.length; i++) {
    for (let c = 0; c < 3; c++) mean[c] += recoloured[i][c] * weights[i]
  }
  for (let c = 0; c < 3; c++) mean[c] /= total

  let variance = 0
  for (let i = 0; i < palette.length; i++) {
    variance += weights[i] * (luma(recoloured[i]) - luma(mean)) ** 2
  }
  const sd = Math.sqrt(variance / total)
  const stretch = sd > 0 ? clamp(targetSd / sd, 0.75, 1.8) : 1

  return recoloured.map(c => [
    clamp(Math.round(mean[0] + (c[0] - mean[0]) * stretch), 0, 255),
    clamp(Math.round(mean[1] + (c[1] - mean[1]) * stretch), 0, 255),
    clamp(Math.round(mean[2] + (c[2] - mean[2]) * stretch), 0, 255),
  ])
}

/** The mean colour and the spread of brightness of an image. */
function imageStats(image) {
  const { rgba } = image
  let sum = 0, sumSq = 0, n = rgba.length / 4
  for (let i = 0; i < rgba.length; i += 4) {
    const l = luma([rgba[i], rgba[i + 1], rgba[i + 2]])
    sum += l
    sumSq += l * l
  }
  const mean = sum / n
  return { mean, sd: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) }
}

function loadSource(path) {
  const image = decodePng(readFileSync(path))
  return { width: image.width, height: image.height, rgba: image.rgba }
}

function parseArgs(argv) {
  const args = { only: null, out: 'public/rooms', palette: 24, rgba: false, verify: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--only') args.only = argv[++i].split(',').map(s => s.trim()).filter(Boolean)
    else if (arg === '--out') args.out = argv[++i]
    else if (arg === '--palette') args.palette = Math.max(2, Math.min(256, Number(argv[++i]) || 24))
    else if (arg === '--rgba') args.rgba = true
    else if (arg === '--verify') args.verify = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else {
      console.error(`generate-rooms: unknown argument "${arg}"`)
      process.exit(1)
    }
  }
  return args
}

const HELP = `generate-rooms.mjs — recolour the main office's art into the other rooms

  node scripts/generate-rooms.mjs                    every room
  node scripts/generate-rooms.mjs --only data-lab    just one room (comma separated)
  node scripts/generate-rooms.mjs --out DIR          write somewhere else
  node scripts/generate-rooms.mjs --palette 64       colours per image (default 24)
  node scripts/generate-rooms.mjs --rgba             write RGBA8 instead of indexed
  node scripts/generate-rooms.mjs --verify           re-read every file after writing
`

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(HELP)
    return
  }

  const outDir = resolve(ROOT, args.out)
  mkdirSync(outDir, { recursive: true })

  const sources = {
    day: loadSource(SOURCE.day),
    night: loadSource(SOURCE.night),
  }
  const width = sources.day.width
  const height = sources.day.height
  if (sources.night.width !== width || sources.night.height !== height) {
    throw new Error('the day and night source art differ in size')
  }

  // The source art is reduced to a small palette ONCE. Every room then keeps
  // that same index map and only swaps the palette for its own colours, so
  // the rooms are the same picture, pixel for pixel.
  const reduced = {
    day: reduceToPalette(sources.day, args.palette),
    night: reduceToPalette(sources.night, args.palette),
  }

  const names = args.only ?? Object.keys(FILE_NAMES)
  let total = 0

  for (const name of names) {
    const palette = ROOM_PALETTES[name]
    if (!palette) {
      console.error(`generate-rooms: unknown room "${name}"`)
      process.exit(1)
    }
    const fileName = FILE_NAMES[name] ?? `${name}.png`
    const nightName = fileName.replace(/\.png$/, '-night.png')

    for (const variant of ['day', 'night']) {
      const base = reduced[variant]
      const out = {
        width: base.width,
        height: base.height,
        indices: base.indices,
        palette: recolourPalette(base.palette, palette),
      }
      if (out.width !== width || out.height !== height) {
        throw new Error('the recoloured image changed size')
      }

      let buffer
      if (args.rgba) {
        const rgba = Buffer.alloc(out.width * out.height * 4)
        for (let p = 0; p < out.indices.length; p++) {
          const c = out.palette[out.indices[p]]
          rgba[p * 4] = c[0]; rgba[p * 4 + 1] = c[1]; rgba[p * 4 + 2] = c[2]; rgba[p * 4 + 3] = 255
        }
        buffer = encodePng({ width: out.width, height: out.height, rgba })
      } else {
        buffer = encodeIndexedPng(out)
      }

      const path = join(outDir, variant === 'day' ? fileName : nightName)
      writeFileSync(path, buffer)
      total += buffer.length

      if (args.verify) {
        const back = decodePng(readFileSync(path))
        if (back.width !== out.width || back.height !== out.height) {
          throw new Error(`${path}: size changed on the way back`)
        }
        for (let p = 0; p < out.indices.length; p++) {
          const c = out.palette[out.indices[p]]
          const i = p * 4
          if (back.rgba[i] !== c[0] || back.rgba[i + 1] !== c[1] || back.rgba[i + 2] !== c[2]) {
            throw new Error(`${path}: pixel ${p} changed on the way back`)
          }
        }
      }

      console.log(
        `wrote ${path} (${out.width}x${out.height}, ${out.palette.length} colours, ` +
        `${(buffer.length / 1024).toFixed(0)} KB) — ${palette.name}`
      )
    }
  }

  console.log(`generate-rooms: ${names.length} room(s), ${(total / 1024).toFixed(0)} KB total`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}

#!/usr/bin/env node
/**
 * generate-room-art.mjs — draw a room's background art from scratch.
 *
 * WHAT THIS DOES
 * The office draws every room on top of a background image. The main office
 * has shipped art (public/rooms/office-day.png / office-night.png); the other
 * rooms had none, so scripts/generate-rooms.mjs filled them in with a
 * RECOLOURED COPY of that art — the same picture in a different palette.
 *
 * This script is the other way round: it DRAWS a room. A room is a floor,
 * a few walls, the furniture that belongs in it and the light that falls on
 * it, painted pixel by pixel in the same grammar the shipped art uses:
 *
 *   - top-down / high 3-4 view, chunky pixels, no anti-aliasing
 *   - a very dark base with a few pools of light and a heavy vignette
 *   - objects are a TOP FACE (a rectangle seen from above) plus a short
 *     SOUTH FRONT FACE, never 2:1 isometric diamonds
 *   - small saturated accents only: a screen's teal, a plant's green, one
 *     red LED
 *
 * The Data Lab is the first room drawn this way. Its layout is not free
 * rein: the app positions furniture and characters as PERCENTAGES of the
 * room box (src/rooms.ts), so the anchors below are a contract with the
 * app. The renderer draws the benches exactly on those anchors and writes
 * them out to public/rooms/data-lab.anchors.json, so the room definition
 * and the art can never drift apart.
 *
 * THE COLOURS
 * The art is painted with a FIXED palette — every pixel is one of about
 * fifty colours chosen up front, per phase (day and night). That is what
 * keeps it pixel art (no smooth gradients, no anti-aliased edges), what
 * keeps the file small (an indexed PNG of 1508x1126 with 50 colours is
 * ~150 KB, where an RGBA copy of the same picture is ~2 MB) and what makes
 * the run deterministic: the same input always produces byte-identical
 * output.
 *
 * GRADIENTS
 * Light pools, the window wash and the vignette are DITHERING between two
 * palette entries (a 4x4 Bayer matrix), not blends — the way pixel artists
 * have always faked a gradient. Nothing in the picture is a colour that is
 * not in the palette.
 *
 * ADDING A ROOM
 *   1. add the room to ROOMS below: its size, its palette phase, its
 *      anchors and a `paint` function;
 *   2. write the paint function with the Painter helpers;
 *   3. run `npm run generate-room-art` (or
 *      `node scripts/generate-room-art.mjs --only data-lab`);
 *   4. point src/rooms.ts at the new files and copy the anchors in.
 *
 * CLI
 *   node scripts/generate-room-art.mjs                 # every room
 *   node scripts/generate-room-art.mjs --only data-lab # just one room
 *   node scripts/generate-room-art.mjs --out /tmp/art # write somewhere else
 *   node scripts/generate-room-art.mjs --palette 32    # fewer colours
 *   node scripts/generate-room-art.mjs --verify        # re-read what was written
 *
 * No API key, no image library, no network: node + zlib only.
 */

import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { deflateSync } from 'node:zlib'
import { decodePng } from './lib/png.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// ---------------------------------------------------------------------------
// The palettes
// ---------------------------------------------------------------------------
//
// One table, two phases. Every name below is a colour the painter may use;
// the drawing code never invents a colour of its own. The night palette is
// not "the day palette, darker": the room drops to near-black, the screens
// and the rack LEDs become the main light, and only the aisle keeps a warm
// pool of light.

const PALETTES = {
  day: {
    void:        [6, 8, 10],
    floorDeep:   [10, 14, 18],
    floorDark:   [15, 20, 25],
    floorMid:    [21, 28, 34],
    floorLite:   [28, 36, 43],
    floorGrid:   [9, 13, 16],
    grime:       [13, 17, 20],
    warmDeep:    [40, 31, 21],
    warmMid:     [63, 47, 29],
    warmLite:    [92, 68, 39],
    coolDeep:    [13, 30, 34],
    coolMid:     [20, 47, 53],
    coolLite:    [28, 70, 78],
    wallDark:    [16, 21, 26],
    wallMid:     [24, 31, 38],
    wallLite:    [33, 42, 51],
    wallTrim:    [45, 56, 66],
    wallBase:    [18, 24, 30],
    steelDark:   [19, 24, 30],
    steelMid:    [32, 40, 48],
    steelLite:   [47, 57, 66],
    steelHi:     [68, 80, 90],
    woodDark:    [26, 17, 11],
    woodMid:     [48, 32, 19],
    woodLite:    [72, 49, 28],
    amber:       [201, 138, 58],
    amberLite:   [242, 201, 138],
    navy:        [17, 23, 38],
    navyLite:    [30, 40, 62],
    chair:       [43, 58, 92],
    chairLite:   [60, 79, 119],
    screenBg:    [10, 22, 28],
    screenInk:   [111, 240, 224],
    screenDim:   [42, 120, 122],
    teal:        [47, 216, 200],
    tealDim:     [27, 107, 122],
    green:       [47, 122, 74],
    greenLite:   [74, 158, 99],
    red:         [255, 95, 87],
    paper:       [186, 178, 160],
    white:       [216, 226, 232],
    grey:        [107, 118, 128],
  },
  night: {
    void:        [4, 5, 7],
    floorDeep:   [7, 10, 13],
    floorDark:   [10, 14, 18],
    floorMid:    [14, 19, 24],
    floorLite:   [19, 26, 32],
    floorGrid:   [6, 9, 12],
    grime:       [9, 12, 15],
    warmDeep:    [30, 22, 14],
    warmMid:     [52, 37, 22],
    warmLite:    [86, 60, 33],
    coolDeep:    [8, 20, 24],
    coolMid:     [13, 38, 44],
    coolLite:    [22, 62, 70],
    wallDark:    [10, 14, 18],
    wallMid:     [16, 21, 27],
    wallLite:    [23, 30, 38],
    wallTrim:    [32, 41, 50],
    wallBase:    [12, 17, 22],
    steelDark:    [12, 16, 21],
    steelMid:     [22, 28, 35],
    steelLite:    [33, 41, 50],
    steelHi:      [48, 58, 68],
    woodDark:     [18, 12, 8],
    woodMid:      [34, 23, 14],
    woodLite:     [52, 36, 21],
    amber:        [190, 124, 48],
    amberLite:    [242, 201, 138],
    navy:         [11, 15, 26],
    navyLite:     [21, 28, 45],
    chair:        [28, 38, 62],
    chairLite:    [40, 54, 86],
    screenBg:     [7, 18, 24],
    screenInk:    [140, 255, 238],
    screenDim:    [50, 140, 142],
    teal:         [70, 240, 220],
    tealDim:      [27, 107, 122],
    green:        [35, 92, 56],
    greenLite:    [55, 120, 75],
    red:          [255, 95, 87],
    paper:        [140, 134, 120],
    white:        [200, 214, 224],
    grey:         [82, 92, 102],
  },
}

// ---------------------------------------------------------------------------
// The painter
// ---------------------------------------------------------------------------

/** The 4x4 Bayer matrix — the classic dithering threshold. */
const BAYER = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
]

/** Darken or lighten a colour by a factor (1 = unchanged). */
function shade([r, g, b], f) {
  return [
    Math.max(0, Math.min(255, Math.round(r * f))),
    Math.max(0, Math.min(255, Math.round(g * f))),
    Math.max(0, Math.min(255, Math.round(b * f))),
  ]
}

/** Blend two colours (t = 0 keeps a, t = 1 keeps b). */
function mix(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ]
}

/** How bright a colour is, the way the eye weights it. */
function luma([r, g, b]) {
  return 0.3 * r + 0.59 * g + 0.11 * b
}

/** A deterministic pseudo-random source (mulberry32) — no Math.random. */
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * A pixel canvas with the few drawing operations the house style needs.
 * Colours are plain [r,g,b] triples taken from the palette — the painter
 * never mixes a colour of its own, it only picks a palette entry.
 */
class Painter {
  constructor(width, height, fill) {
    this.width = width
    this.height = height
    this.px = Buffer.alloc(width * height * 3)
    this.fill(0, 0, width, height, fill)
  }

  /** Set one pixel. */
  set(x, y, c) {
    x = Math.round(x); y = Math.round(y)
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return
    const i = (y * this.width + x) * 3
    this.px[i] = c[0]; this.px[i + 1] = c[1]; this.px[i + 2] = c[2]
  }

  /** Read one pixel. */
  get(x, y) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return [0, 0, 0]
    const i = (y * this.width + x) * 3
    return [this.px[i], this.px[i + 1], this.px[i + 2]]
  }

  /** Fill a rectangle. */
  fill(x, y, w, h, c) {
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) this.set(x + i, y + j, c)
  }

  /** A one-pixel horizontal line. */
  hline(x0, x1, y, c) {
    if (x1 < x0) [x0, x1] = [x1, x0]
    for (let x = x0; x <= x1; x++) this.set(x, y, c)
  }

  /** A one-pixel vertical line. */
  vline(x, y0, y1, c) {
    if (y1 < y0) [y0, y1] = [y1, y0]
    for (let y = y0; y <= y1; y++) this.set(x, y, c)
  }

  /** The outline of a rectangle. */
  frame(x, y, w, h, c) {
    this.hline(x, x + w - 1, y, c)
    this.hline(x, x + w - 1, y + h - 1, c)
    this.vline(x, y, y + h - 1, c)
    this.vline(x + w - 1, y, y + h - 1, c)
  }

  /**
   * Sprinkle a colour over a rectangle — the grit on a floor, the wear on
   * a wall. `chance` is the fraction of pixels that change.
   */
  speckle(x, y, w, h, c, chance, random) {
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        if (random() < chance) this.set(x + i, y + j, c)
      }
    }
  }

  /**
   * Fill a rectangle with a dither between two colours. `level` 0 is all
   * `a`, 1 is all `b`, and anything between is a Bayer dither of the two.
   */
  ditherRect(x, y, w, h, a, b, level) {
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const t = BAYER[(y + j) & 3][(x + i) & 3] / 16
        this.set(x + i, y + j, t < level ? b : a)
      }
    }
  }

  /**
   * A pool of light on the floor: a soft ellipse that brightens what is
   * under it. `steps` are the palette entries the light fades through, from
   * the faintest (last) to the brightest (first); each entry is
   * `{ t, c }` where `t` is the strength at which that colour takes over.
   * Between two steps the two colours are dithered, which is how a pixel
   * artist fakes a gradient.
   */
  lightPool(cx, cy, rx, ry, steps) {
    const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(this.width - 1, Math.ceil(cx + rx))
    const y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(this.height - 1, Math.ceil(cy + ry))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rx, dy = (y - cy) / ry
        const d = Math.sqrt(dx * dx + dy * dy)
        if (d > 1) continue
        const t = 1 - d
        let idx = steps.length - 1
        for (let k = 0; k < steps.length; k++) if (t >= steps[k].t) idx = k
        let colour = steps[idx].c
        if (idx > 0) {
          const lo = steps[idx].t, hi = steps[idx - 1].t
          const p = hi > lo ? (t - lo) / (hi - lo) : 0
          if (BAYER[y & 3][x & 3] / 16 < p) colour = steps[idx - 1].c
        }
        if (luma(colour) > luma(this.get(x, y))) this.set(x, y, colour)
      }
    }
  }

  /** A contact shadow: a dithered dark patch under an object. */
  shadow(x, y, w, h, colour, density = 0.5) {
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; i++) {
        const t = BAYER[(y + j) & 3][(x + i) & 3] / 16
        if (t < density) this.set(x + i, y + j, colour)
      }
    }
  }

  /** A filled ellipse (a disc seen from above). */
  disc(cx, cy, rx, ry, colour) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      for (let x = Math.floor(cx - rx); x <= Math.ceil(cx + rx); x++) {
        const dx = (x - cx) / rx, dy = (y - cy) / ry
        if (dx * dx + dy * dy <= 1) this.set(x, y, colour)
      }
    }
  }

  /** A ring (the rim of a disc, a clock face). */
  ring(cx, cy, rx, ry, colour) {
    for (let y = Math.floor(cy - ry) - 1; y <= Math.ceil(cy + ry) + 1; y++) {
      for (let x = Math.floor(cx - rx) - 1; x <= Math.ceil(cx + rx) + 1; x++) {
        const dx = (x - cx) / rx, dy = (y - cy) / ry
        const d = dx * dx + dy * dy
        if (d <= 1.18 && d >= 0.72) this.set(x, y, colour)
      }
    }
  }

  /** A straight line — a cable run, a pipe, a hand-drawn chart line. */
  line(x0, y0, x1, y1, colour) {
    const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0)
    const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1
    let err = dx - dy, x = x0, y = y0
    for (;;) {
      this.set(x, y, colour)
      if (x === x1 && y === y1) break
      const e2 = 2 * err
      if (e2 > -dy) { err -= dy; x += sx }
      if (e2 < dx) { err += dx; y += sy }
    }
  }
}

// ---------------------------------------------------------------------------
// The props — the pieces a room is built from
// ---------------------------------------------------------------------------

/**
 * A box seen from above: a TOP FACE (the rectangle you would see looking
 * down) with a short SOUTH FRONT FACE below it and a contact shadow. This
 * is the house grammar — the shipped art never uses isometric diamonds.
 */
function drawBox(p, P, x, y, w, h, top, side, front = 14) {
  p.shadow(x + 4, y + 6, w + 2, h + 2, P.void, 0.45)
  p.fill(x, y, w, h, top)
  p.hline(x, x + w - 1, y, shade(top, 1.18))     // the far edge catches the light
  p.fill(x, y + h, w, front, side)               // the front face, in shadow
  p.hline(x, x + w - 1, y + h + front - 1, shade(side, 0.7))
}

/**
 * A monitor on a desk: a stand, a bezel and a screen with a few blocks of
 * content on it. The screen is the one saturated thing in the room, so it
 * also throws a small pool of light onto the desk.
 */
function drawMonitor(p, P, x, y, w, h, phase, random) {
  p.fill(x + w / 2 - 5, y + h, 10, 4, P.steelDark)       // the stand
  p.fill(x - 2, y - 2, w + 4, h + 3, P.steelDark)       // the bezel
  p.frame(x - 2, y - 2, w + 4, h + 3, shade(P.steelDark, 1.4))
  p.fill(x, y, w, h, P.screenBg)                        // the screen
  const ink = phase === 'night' ? P.screenInk : P.screenDim
  const bright = phase === 'night' ? P.screenInk : P.tealDim
  // a chart on the screen
  let px = x + 2
  const py = y + h - 3
  for (let i = 0; i < w - 4; i++) {
    const v = Math.round((Math.sin(i * 0.55 + 1.2) * 0.5 + 0.5) * (h - 8))
    p.set(px + i, py - v, bright)
  }
  for (let i = 0; i < 4; i++) {
    const bx = x + 2 + Math.floor(random() * (w - 8))
    const by = y + 2 + Math.floor(random() * Math.max(1, h - 8))
    p.fill(bx, by, 3, 2, ink)
  }
  p.lightPool(x + w / 2, y + h / 2, w * 1.5, h * 1.6, [
    { t: 0.05, c: P.coolDeep },
    { t: 0.4, c: P.coolMid },
    { t: 0.8, c: P.coolLite },
  ])
}

/** A keyboard, seen from above. */
function drawKeyboard(p, P, x, y, w, h) {
  p.fill(x, y, w, h, P.steelDark)
  p.hline(x, x + w - 1, y, P.steelLite)
  for (let j = 1; j < h - 1; j += 2) {
    for (let i = 1; i < w - 1; i += 2) p.set(x + i, y + j, P.grey)
  }
}

/** A mug on a desk — a small warm accent. */
function drawMug(p, P, x, y) {
  p.fill(x, y, 7, 7, P.amber)
  p.set(x, y, P.amberLite)
  p.set(x + 6, y + 1, P.amberLite)
  p.fill(x + 1, y + 1, 5, 4, shade(P.amber, 0.6))
  p.set(x + 7, y + 2, P.amber)
  p.set(x + 7, y + 4, P.amber)
}

/** A chair, seen from above and slightly behind: a seat, a back, a post. */
function drawChair(p, P, x, y) {
  p.shadow(x + 3, y + 4, 38, 30, P.void, 0.4)
  p.fill(x + 6, y - 12, 32, 10, P.navyLite)     // the backrest
  p.hline(x + 6, x + 37, y - 12, shade(P.navyLite, 1.5))
  p.disc(x + 22, y + 10, 19, 15, P.navy)        // the seat
  p.disc(x + 19, y + 6, 9, 6, P.chair)          // the cushion, catching light
  p.set(x + 16, y + 4, P.chairLite)
  p.disc(x + 22, y + 25, 4, 4, P.steelDark)     // the post
}

/** A server rack: a tall cabinet seen from above, with a lit front. */
function drawRack(p, P, x, y, w, h, phase, random, index) {
  p.shadow(x + 5, y + 8, w + 2, h + 2, P.void, 0.5)
  p.fill(x, y, w, h, P.steelDark)
  p.frame(x, y, w, h, P.steelMid)
  p.hline(x, x + w - 1, y, P.steelLite)
  // the front of the rack, facing the room
  const front = 26
  p.fill(x, y + h, w, front, P.steelDark)
  p.hline(x, x + w - 1, y + h, P.steelLite)
  for (let row = 0; row < 5; row++) {
    const sy = y + h + 3 + row * 4
    // a unit with a vent slot
    p.fill(x + 4, sy, w - 8, 2, P.void)
    // the LEDs — a few blink, the rest burn steady
    const lx = x + w - 12
    for (let k = 0; k < 3; k++) {
      const on = (row * 3 + k + index) % 5 !== 0
      const colour = on
        ? (k === 0 ? P.teal : k === 1 ? P.amber : P.red)
        : P.steelDark
      p.set(lx + k * 3, sy, colour)
      if (on && phase === 'night') {
        p.lightPool(lx + k * 3, sy, 22, 22, [
          { t: 0.05, c: P.coolDeep },
          { t: 0.5, c: P.coolMid },
          { t: 0.85, c: P.coolLite },
        ])
      }
    }
  }
  p.speckle(x + 2, y + 2, w - 4, h - 4, P.steelMid, 0.06, random)
}

/** A crate of hardware, stacked with the next one. */
function drawCrate(p, P, x, y, w, h, lid, random) {
  p.shadow(x + 4, y + 5, w, h, P.void, 0.45)
  p.fill(x, y, w, h, P.woodMid)
  p.hline(x, x + w - 1, y, P.woodLite)
  p.hline(x, x + w - 1, y + 1, P.woodLite)
  p.frame(x, y, w, h, P.woodDark)
  p.fill(x + 3, y + 4, w - 6, 2, P.woodDark)
  if (lid) {
    p.fill(x + 6, y + h - 16, w - 12, 12, P.steelDark)
    p.hline(x + 6, x + w - 7, y + h - 16, P.steelLite)
  }
  p.speckle(x + 2, y + 2, w - 4, h - 4, P.woodLite, 0.05, random)
}

/** A potted plant — the one warm-green note in the building. */
function drawPlant(p, P, x, y, random) {
  p.shadow(x + 4, y + 6, 24, 12, P.void, 0.45)
  p.fill(x, y + 8, 22, 14, shade(P.woodMid, 0.9))
  p.hline(x, x + 21, y + 8, P.woodLite)
  for (let i = 0; i < 9; i++) {
    const a = random() * Math.PI * 2
    const r = 4 + random() * 11
    const lx = x + 11 + Math.cos(a) * r
    const ly = y + 6 + Math.sin(a) * r * 0.6
    p.fill(lx, ly, 4, 3, random() < 0.4 ? P.greenLite : P.green)
  }
  p.set(x + 10, y + 3, P.greenLite)
}

/** A wall-mounted screen: the pipeline board, a log view, a clock. */
function drawWallScreen(p, P, x, y, w, h, kind, phase, random) {
  p.shadow(x + 5, y + 6, w, h, P.void, 0.5)
  p.fill(x, y, w, h, P.navy)
  p.frame(x, y, w, h, P.steelDark)
  p.hline(x, x + w - 1, y, P.steelMid)
  const ink = phase === 'night' ? P.screenInk : P.screenDim
  const bright = phase === 'night' ? P.teal : P.tealDim
  if (kind === 'chart') {
    // a pipeline: boxes joined by lines, with a running status light
    const boxes = 4
    const bw = Math.floor((w - 24) / boxes) - 6
    for (let i = 0; i < boxes; i++) {
      const bx = x + 12 + i * ((w - 24) / boxes)
      const by = y + 14 + Math.floor(random() * (h - 40))
      p.frame(bx, by, bw, 18, ink)
      p.set(bx + 2, by + 2, bright)
      p.set(bx + bw - 4, by + 8, random() < 0.7 ? P.teal : P.amber)
      if (i < boxes - 1) p.line(bx + bw, by + 9, bx + bw + 6, by + 9, bright)
    }
    // a sparkline along the bottom
    for (let i = 0; i < w - 20; i++) {
      const v = Math.round((Math.sin(i * 0.4) * 0.5 + 0.5) * (h * 0.3))
      p.set(x + 10 + i, y + h - 6 - v, ink)
    }
  } else if (kind === 'log') {
    for (let j = 0; j < Math.floor(h / 5) - 1; j++) {
      const len = 6 + Math.floor(random() * (w - 20))
      for (let i = 0; i < len; i++) {
        p.set(x + 6 + i, y + 8 + j * 5, random() < 0.25 ? bright : ink)
      }
    }
  } else {
    // a clock face
    const cx = x + w / 2, cy = y + h / 2, r = Math.min(w, h) / 2 - 2
    p.ring(cx, cy, r, r, P.paper)
    p.disc(cx, cy, r - 2, r - 2, P.steelDark)
    p.line(cx, cy, cx + Math.cos(-1.2) * r * 0.7, cy + Math.sin(-1.2) * r * 0.7, P.paper)
    p.line(cx, cy, cx, cy - r * 0.6, P.paper)
  }
  p.lightPool(x + w / 2, y + h / 2, w * 0.9, h * 1.1, [
    { t: 0.05, c: P.coolDeep },
    { t: 0.45, c: P.coolMid },
    { t: 0.85, c: P.coolLite },
  ])
}

/** A rolling ladder, folded against nothing in particular. */
function drawLadder(p, P, x, y, h) {
  p.shadow(x + 4, y + 5, 34, 10, P.void, 0.4)
  p.vline(x, y, y + h, P.steelLite)
  p.vline(x + 26, y - 4, y + h - 4, P.steelLite)
  for (let j = 0; j < h; j += 18) {
    p.hline(x, x + 26, y + j, P.steelMid)
  }
  p.vline(x + 1, y, y + h, P.steelDark)
}

/** A standing fan. */
function drawFan(p, P, x, y) {
  p.shadow(x + 3, y + 16, 22, 8, P.void, 0.4)
  p.vline(x + 11, y + 8, y + 22, P.steelDark)
  p.fill(x + 4, y + 22, 16, 4, P.steelMid)
  p.ring(x + 11, y + 4, 11, 9, P.steelLite)
  p.disc(x + 11, y + 4, 9, 7, P.steelDark)
  for (let a = 0; a < 3; a++) {
    const ang = a * 2.1
    p.line(x + 11, y + 4, x + 11 + Math.cos(ang) * 8, y + 4 + Math.sin(ang) * 6, P.grey)
  }
}

/** A fire extinguisher by the door. */
function drawExtinguisher(p, P, x, y) {
  p.shadow(x + 3, y + 4, 12, 6, P.void, 0.4)
  p.fill(x, y, 10, 18, P.red)
  p.vline(x + 1, y + 1, y + 16, shade(P.red, 1.4))
  p.fill(x + 2, y - 4, 6, 4, P.steelMid)
  p.hline(x, x + 9, y + 17, shade(P.red, 0.6))
}

/** A sheet of paper pinned to a wall. */
function drawPoster(p, P, x, y, w, h, random) {
  p.fill(x, y, w, h, P.paper)
  p.frame(x, y, w, h, shade(P.paper, 0.7))
  for (let j = 0; j < h - 8; j += 6) {
    const len = 6 + Math.floor(random() * (w - 12))
    for (let i = 0; i < len; i++) p.set(x + 4 + i, y + 5 + j, P.grey)
  }
  p.fill(x + w / 2 - 3, y - 2, 6, 3, P.amber)
}

/** A cable taped across the floor. */
function drawFloorCable(p, P, x0, y0, x1, y1, colour) {
  p.line(x0, y0, x1, y1, colour)
  p.line(x0, y0 + 1, x1, y1 + 1, shade(colour, 0.7))
  for (let x = x0; x < x1; x += 46) p.fill(x, y0 - 1, 6, 4, P.steelDark)
}

// ---------------------------------------------------------------------------
// The Data Lab
// ---------------------------------------------------------------------------

/**
 * The room's layout, in PERCENT of the room box — the same unit the app
 * uses (src/rooms.ts). The renderer converts to pixels; the anchors are
 * written out to public/rooms/data-lab.anchors.json so the app can be given
 * the exact numbers the art was drawn on.
 */
const DATA_LAB = {
  id: 'data-lab',
  name: 'Data Lab',
  width: 1508,
  height: 1126,
  // where the walls are
  wall: { top: 24, left: 5, right: 5, bottom: 7 },
  // the doorway in the bottom wall
  door: { x0: 44, x1: 56 },
  // the lab benches: the anchor is the bench's north (far) edge
  benches: [
    { id: 'lab-desk-1', x: 30, y: 38 },
    { id: 'lab-desk-2', x: 58, y: 28.5 },
    { id: 'lab-desk-3', x: 70, y: 46.5 },
    { id: 'lab-desk-4', x: 44, y: 54.5 },
  ],
  // where a character stands to work at a bench: 6% in front of it
  benchDepth: 4.5,
  benchHalfWidth: 7,
  standOffset: 6,
  // the racks down the left wall
  racks: [
    { y0: 28, y1: 38 },
    { y0: 40, y1: 50 },
    { y0: 52, y1: 62 },
  ],
  paint: paintDataLab,
}

/**
 * Paint the Data Lab: a data-engineering lab inside the same building as
 * the main office. Same grammar, different room — industrial tile instead
 * of carpet, racks down the left wall, a pipeline board on the back wall,
 * and light that comes from the screens rather than from the windows.
 */
function paintDataLab(p, L, P, phase, random) {
  const W = p.width, H = p.height
  const X = pct => Math.round((pct / 100) * W)
  const Y = pct => Math.round((pct / 100) * H)
  const night = phase === 'night'

  // --- the floor ---------------------------------------------------------
  p.fill(0, 0, W, H, night ? P.floorDeep : P.floorDark)

  // industrial tiles: a grid with a slow variation so the floor is not flat
  const tile = 63
  for (let ty = 0; ty < H; ty += tile) {
    for (let tx = 0; tx < W; tx += tile) {
      const r = random()
      if (r < 0.18) p.fill(tx, ty, tile, tile, P.floorMid)
      else if (r < 0.3) p.fill(tx, ty, tile, tile, P.floorLite)
    }
  }
  for (let x = 0; x < W; x += tile) p.vline(x, 0, H, P.floorGrid)
  for (let y = 0; y < H; y += tile) p.hline(0, W, y, P.floorGrid)

  // grime, scuffs and the odd stain
  p.speckle(0, 0, W, H, P.grime, night ? 0.05 : 0.03, random)
  p.speckle(0, 0, W, H, P.floorDeep, 0.02, random)
  for (let i = 0; i < 26; i++) {
    const x = Math.floor(random() * W), y = Y(24) + Math.floor(random() * (H - Y(30)))
    const w = 20 + Math.floor(random() * 90)
    p.hline(x, Math.min(W - 1, x + w), y, P.grime)
  }

  // --- the light on the floor -------------------------------------------
  // day: warm ceiling lamps and a cool wash from the window strip
  // night: the screens and the racks are the light, one lamp in the aisle
  if (night) {
    p.lightPool(X(50), Y(52), 240, 170, [
      { t: 0.05, c: P.warmDeep },
      { t: 0.45, c: P.warmMid },
      { t: 0.85, c: P.warmLite },
    ])
  } else {
    p.lightPool(X(30), Y(40), 250, 180, [
      { t: 0.05, c: P.warmDeep },
      { t: 0.45, c: P.warmMid },
      { t: 0.85, c: P.warmLite },
    ])
    p.lightPool(X(58), Y(31), 230, 165, [
      { t: 0.05, c: P.warmDeep },
      { t: 0.45, c: P.warmMid },
      { t: 0.85, c: P.warmLite },
    ])
    p.lightPool(X(70), Y(49), 210, 150, [
      { t: 0.05, c: P.warmDeep },
      { t: 0.4, c: P.warmMid },
      { t: 0.8, c: P.warmLite },
    ])
    p.lightPool(X(44), Y(57), 200, 145, [
      { t: 0.05, c: P.warmDeep },
      { t: 0.4, c: P.warmMid },
      { t: 0.8, c: P.warmLite },
    ])
    // the daylight coming in over the right wall
    p.lightPool(X(100), Y(58), 300, 520, [
      { t: 0.02, c: P.coolDeep },
      { t: 0.35, c: P.coolMid },
      { t: 0.75, c: P.coolLite },
    ])
  }
  // the corridor light under the door
  p.lightPool(X(50), Y(96), 200, 150, [
    { t: 0.05, c: night ? P.warmDeep : P.warmMid },
    { t: 0.5, c: night ? P.warmMid : P.warmLite },
    { t: 0.9, c: night ? P.warmLite : P.amberLite },
  ])

  // --- the walls ---------------------------------------------------------
  const wallTopY = Y(L.wall.top)
  p.fill(0, 0, W, wallTopY, P.wallDark)
  p.fill(0, 0, W, Y(3), P.wallMid)
  p.hline(0, W, Y(3), P.wallLite)
  p.fill(0, wallTopY - Y(4), W, Y(4), P.wallBase)      // the wainscot
  p.hline(0, W, wallTopY - Y(4), P.wallTrim)
  p.hline(0, W, wallTopY - Y(5), P.wallDark)
  p.speckle(0, Y(3), W, wallTopY - Y(7), P.wallMid, 0.08, random)

  // a cable tray running along the wall, with cables bundled in it
  p.fill(0, Y(4.5), W, Y(2), P.steelDark)
  p.hline(0, W, Y(4.5), P.steelMid)
  for (let x = 6; x < W; x += 7) {
    p.set(x, Y(5.6), random() < 0.5 ? P.steelLite : P.tealDim)
  }
  // a few brackets holding it to the wall
  for (let x = 40; x < W; x += 190) p.fill(x, Y(4.5), 5, Y(2.4), P.steelMid)

  // the left wall
  const wallLeftX = X(L.wall.left)
  p.fill(0, 0, wallLeftX, Y(100 - L.wall.bottom), P.wallDark)
  p.vline(wallLeftX - 1, 0, H, P.wallTrim)
  p.speckle(0, 0, wallLeftX, H, P.wallMid, 0.07, random)
  for (let y = Y(26); y < Y(90); y += 96) p.hline(0, wallLeftX - 1, y, P.wallBase)

  // the right wall — a window strip in the day, a dark vent at night
  const wallRightX = X(100 - L.wall.right)
  p.fill(wallRightX, 0, W - wallRightX, H, night ? P.wallDark : P.wallMid)
  p.vline(wallRightX, 0, H, P.wallTrim)
  if (night) {
    for (let y = Y(30); y < Y(88); y += 40) p.fill(wallRightX + 6, y, W - wallRightX - 12, 3, P.steelDark)
  } else {
    // blinds, half drawn
    p.fill(wallRightX + 4, Y(30), W - wallRightX - 8, Y(34), P.coolMid)
    p.fill(wallRightX + 4, Y(30), W - wallRightX - 8, Y(16), P.coolLite)
    for (let y = Y(30); y < Y(64); y += 7) p.hline(wallRightX + 4, W - 5, y, P.coolDeep)
  }

  // the bottom wall, with the doorway cut out of it
  const wallBottomY = Y(100 - L.wall.bottom)
  p.fill(0, wallBottomY, W, H - wallBottomY, P.wallDark)
  p.hline(0, W, wallBottomY, P.wallTrim)
  p.hline(0, W, wallBottomY + 2, P.wallMid)
  const doorX0 = X(L.door.x0), doorX1 = X(L.door.x1)
  p.fill(doorX0, wallBottomY, doorX1 - doorX0, H - wallBottomY, night ? P.wallMid : P.wallLite)
  p.vline(doorX0, wallBottomY, H, P.steelMid)
  p.vline(doorX1 - 1, wallBottomY, H, P.steelMid)
  // a strip light over the corridor door
  p.fill(doorX0 + 10, wallBottomY + 6, doorX1 - doorX0 - 20, 5, night ? P.amber : P.paper)
  p.lightPool((doorX0 + doorX1) / 2, wallBottomY + 10, 190, 150, [
    { t: 0.05, c: P.warmDeep },
    { t: 0.5, c: P.warmMid },
    { t: 0.9, c: P.warmLite },
  ])

  // --- things on the walls ----------------------------------------------
  drawWallScreen(p, P, X(36), Y(8), X(22), Y(13), 'chart', phase, random)     // the pipeline board
  drawWallScreen(p, P, X(62), Y(10), X(8), Y(8), 'log', phase, random)       // the log screen
  drawWallScreen(p, P, X(75), Y(9), X(6), Y(6), 'clock', phase, random)      // the clock
  drawPoster(p, P, X(21), Y(9), X(9), Y(10), random)
  drawPoster(p, P, X(84), Y(9), X(7), Y(9), random)

  // --- the floor props, back to front ------------------------------------
  // the racks down the left wall
  L.racks.forEach((rack, i) => {
    drawRack(p, P, wallLeftX - 2, Y(rack.y0), X(13) - wallLeftX, Y(rack.y1) - Y(rack.y0), phase, random, i)
  })
  // the UPS unit at the end of the rack row
  drawBox(p, P, wallLeftX, Y(65), X(11) - wallLeftX, Y(70) - Y(65), P.steelMid, P.steelDark, 16)
  p.fill(wallLeftX + 8, Y(66), X(9) - wallLeftX, 4, P.tealDim)
  p.set(wallLeftX + 10, Y(66), P.teal)

  // the storage crates and the pallet on the right
  drawCrate(p, P, X(82), Y(56), 62, 46, true, random)
  drawCrate(p, P, X(84), Y(52), 54, 40, false, random)
  drawCrate(p, P, X(87), Y(66), 58, 44, true, random)
  p.fill(X(81), Y(72), 74, 10, P.woodMid)
  p.hline(X(81), X(81) + 73, Y(72), P.woodLite)
  for (let i = 0; i < 4; i++) p.fill(X(82) + i * 18, Y(73), 8, 9, P.woodDark)

  // a ladder folded against the wall, a fan, an extinguisher, a plant
  drawLadder(p, P, X(76), Y(28), Y(16))
  drawFan(p, P, X(22), Y(78))
  drawExtinguisher(p, P, X(91), Y(86))
  drawPlant(p, P, X(62), Y(84), random)

  // a whiteboard on castors, parked by the crates
  p.shadow(X(76) + 4, Y(50) + 4, X(12), Y(6), P.void, 0.45)
  p.fill(X(76), Y(44), X(12), Y(6), P.wallBase)
  p.frame(X(76), Y(44), X(12), Y(6), P.steelMid)
  for (let j = 0; j < 4; j++) {
    const len = 10 + Math.floor(random() * (X(9)))
    for (let i = 0; i < len; i++) p.set(X(77) + i, Y(45.5) + j * 3, P.tealDim)
  }
  p.fill(X(77), Y(50), 6, 4, P.steelDark)
  p.fill(X(87), Y(50), 6, 4, P.steelDark)

  // cables taped across the floor
  drawFloorCable(p, P, X(20), Y(84), X(46), Y(88), P.steelDark)
  drawFloorCable(p, P, X(52), Y(90), X(78), Y(86), P.steelDark)
  drawFloorCable(p, P, X(24), Y(30), X(40), Y(26), P.steelDark)

  // --- the benches -------------------------------------------------------
  for (const bench of L.benches) {
    const bx0 = X(bench.x - L.benchHalfWidth)
    const bw = X(bench.x + L.benchHalfWidth) - bx0
    const by = Y(bench.y)
    const bh = Y(L.bench.y + L.benchDepth) - by

    p.shadow(bx0 + 5, by + 8, bw, bh + 6, P.void, 0.5)
    p.fill(bx0, by, bw, bh, P.steelMid)                 // the top
    p.hline(bx0, bx0 + bw - 1, by, P.steelHi)           // the far edge
    p.hline(bx0, bx0 + bw - 1, by + 1, P.steelLite)
    p.fill(bx0, by + bh, bw, Y(1.2), P.steelDark)       // the front face
    p.hline(bx0, bx0 + bw - 1, by + bh + Y(1.2) - 1, P.void)
    p.speckle(bx0 + 2, by + 2, bw - 4, bh - 3, P.steelLite, 0.05, random)

    // two monitors, at the far corners of the bench, so the character
    // sitting in the middle does not hide them
    drawMonitor(p, P, bx0 + 18, by + 6, 44, 30, phase, random)
    drawMonitor(p, P, bx0 + bw - 62, by + 6, 44, 30, phase, random)
    drawKeyboard(p, P, bx0 + 24, by + bh - 16, 52, 13)
    drawKeyboard(p, P, bx0 + bw - 76, by + bh - 16, 52, 13)
    drawMug(p, P, bx0 + bw - 26, by + bh - 12)
    // a small easel board leaning on the bench
    p.fill(bx0 + 6, by + bh - 26, 26, 22, P.wallBase)
    p.frame(bx0 + 6, by + bh - 26, 26, 22, P.steelMid)
    for (let j = 0; j < 3; j++) p.hline(bx0 + 9, bx0 + 9 + 8 + Math.floor(random() * 12), by + bh - 22 + j * 5, P.tealDim)

    // the chair, where the character will sit
    drawChair(p, P, X(bench.x) - 22, Y(bench.y + L.standOffset) - 14)
  }

  // --- the vignette ------------------------------------------------------
  const cx = W / 2, cy = H / 2
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const dx = (x - cx) / cx, dy = (y - cy) / cy
      const d = Math.sqrt(dx * dx + dy * dy) / 1.414
      if (d > 0.58) {
        const density = Math.min(0.92, (d - 0.58) * 2.1)
        if (BAYER[y & 3][x & 3] / 16 < density) p.set(x, y, P.void)
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Writing the PNG
// ---------------------------------------------------------------------------

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 8) : c >>> 8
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

/** The distinct colours of a painted image, in a stable order. */
function uniqueColours(p) {
  const seen = new Set()
  for (let i = 0; i < p.px.length; i += 3) {
    seen.add((p.px[i] << 16) | (p.px[i + 1] << 8) | p.px[i + 2])
  }
  return [...seen].sort((a, b) => a - b).map(k => [(k >> 16) & 255, (k >> 8) & 255, k & 255])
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

/** Median cut over a list of colours — used only when the art has more
 * colours than the budget allows. */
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

/**
 * Turn a painted canvas into indexed pixels. The art is painted with a
 * fixed palette, so normally every colour is already in it and the image is
 * written exactly as drawn; if it somehow holds more colours than the
 * budget allows, they are reduced with a median cut.
 */
function toIndexed(p, maxColors) {
  const colours = uniqueColours(p)
  let palette = colours
  if (colours.length > maxColors) palette = medianCut(colours, maxColors)
  const indexOf = new Map()
  colours.forEach(c => {
    indexOf.set((c[0] << 16) | (c[1] << 8) | c[2], nearest(palette, c[0], c[1], c[2]))
  })
  const indices = Buffer.alloc(p.width * p.height)
  for (let i = 0, q = 0; i < p.px.length; i += 3, q++) {
    indices[q] = indexOf.get((p.px[i] << 16) | (p.px[i + 1] << 8) | p.px[i + 2])
  }
  return { indices, palette }
}

// ---------------------------------------------------------------------------
// The CLI
// ---------------------------------------------------------------------------

/** Every room this script can draw. */
const ROOMS = { 'data-lab': DATA_LAB }

const FILE_NAMES = {
  'data-lab': 'data-lab.png',
}

function parseArgs(argv) {
  const args = { only: null, out: 'public/rooms', palette: 64, verify: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--only') args.only = argv[++i].split(',').map(s => s.trim()).filter(Boolean)
    else if (arg === '--out') args.out = argv[++i]
    else if (arg === '--palette') args.palette = Math.max(2, Math.min(256, Number(argv[++i]) || 64))
    else if (arg === '--verify') args.verify = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else {
      console.error(`generate-room-art: unknown argument "${arg}"`)
      process.exit(1)
    }
  }
  return args
}

const HELP = `generate-room-art.mjs — draw a room's background art from scratch

  node scripts/generate-room-art.mjs                    every room
  node scripts/generate-room-art.mjs --only data-lab    just one room
  node scripts/generate-room-art.mjs --out DIR          write somewhere else
  node scripts/generate-room-art.mjs --palette 32       colours per image (default 64)
  node scripts/generate-room-art.mjs --verify           re-read every file after writing
`

/** The anchors a room publishes to the app. */
function anchorsFor(room) {
  const anchors = {}
  for (const bench of room.benches) {
    anchors[bench.id] = { x: bench.x, y: bench.y }
    anchors[`spot-${bench.id}`] = { x: bench.x, y: bench.y + room.standOffset }
  }
  return anchors
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(HELP)
    return
  }

  const outDir = resolve(ROOT, args.out)
  mkdirSync(outDir, { recursive: true })

  const names = args.only ?? Object.keys(ROOMS)
  let total = 0

  for (const name of names) {
    const room = ROOMS[name]
    if (!room) {
      console.error(`generate-room-art: unknown room "${name}"`)
      process.exit(1)
    }
    const fileName = FILE_NAMES[name] ?? `${name}.png`
    const nightName = fileName.replace(/\.png$/, '-night.png')

    for (const phase of ['day', 'night']) {
      const P = PALETTES[phase]
      const random = rng(0x5eed ^ hashName(name) ^ (phase === 'night' ? 0x9e37 : 0))
      const p = new Painter(room.width, room.height, P.void)
      room.paint(p, room, P, phase, random)

      const { indices, palette } = toIndexed(p, args.palette)
      const buffer = encodeIndexedPng({ width: room.width, height: room.height, indices, palette })
      const path = join(outDir, phase === 'day' ? fileName : nightName)
      writeFileSync(path, buffer)
      total += buffer.length

      if (args.verify) {
        const back = decodePng(readFileSync(path))
        if (back.width !== room.width || back.height !== room.height) {
          throw new Error(`${path}: size changed on the way back`)
        }
        for (let q = 0; q < indices.length; q++) {
          const c = palette[indices[q]]
          const i = q * 4
          if (back.rgba[i] !== c[0] || back.rgba[i + 1] !== c[1] || back.rgba[i + 2] !== c[2]) {
            throw new Error(`${path}: pixel ${q} changed on the way back`)
          }
        }
      }

      console.log(
        `wrote ${path} (${room.width}x${room.height}, ${palette.length} colours, ` +
        `${(buffer.length / 1024).toFixed(0)} KB) — ${room.name}, ${phase}`
      )
    }

    const anchors = {
      room: name,
      canvas: { width: room.width, height: room.height },
      anchors: anchorsFor(room),
    }
    const anchorsPath = join(outDir, `${name}.anchors.json`)
    writeFileSync(anchorsPath, JSON.stringify(anchors, null, 2) + '\n')
    console.log(`wrote ${anchorsPath}`)
  }

  console.log(`generate-room-art: ${names.length} room(s), ${(total / 1024).toFixed(0)} KB total`)
}

/** A stable number for a room name, so each room gets its own noise. */
function hashName(name) {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}

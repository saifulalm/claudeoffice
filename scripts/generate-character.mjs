#!/usr/bin/env node
/**
 * Mint a new office character from an existing sprite sheet, with no API key
 * and no native image library:
 *
 *   node scripts/generate-character.mjs --from employee-3 --to data-engineer-1 \
 *        --shirt "#0f766e" --hair "#3f2d1e"
 *
 * It copies the four direction sheets of the source character
 * (public/sprites/characters/<from>-<facing>.png) and repaints the pixels that
 * carry the character's shirt and hair, so the new character keeps the source's
 * silhouette, walk cycle and proportions but reads as a different person.
 *
 * Options
 *   --from <base>     source character base name (the sheet's file prefix)
 *   --to   <base>     new character base name to write
 *   --shirt <colour>  target shirt colour (hex or hsl()); the source shirt hue
 *                     is detected automatically
 *   --hair  <colour>  optional target hair colour
 *   --out  <dir>      output directory (default public/sprites/characters)
 *
 * The recolour is a hue rotation of the source's dominant saturated colour
 * (the shirt) and of the hair band, so shading — the highlights and the
 * shadows on the folds — is preserved: each pixel keeps its lightness and
 * saturation and only the hue moves.
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { decodePng, encodePng } from './lib/png.mjs'

const FACINGS = ['front-left', 'front-right', 'rear-left', 'rear-right']

// ---------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------

function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) throw new Error(`not a hex colour: ${hex}`)
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgbToHsl([r, g, b]) {
  const rn = r / 255, gn = g / 255, bn = b / 255
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn)
  const l = (max + min) / 2
  const d = max - min
  if (d === 0) return [0, 0, l]
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
  let h
  if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0))
  else if (max === gn) h = (bn - rn) / d + 2
  else h = (rn - gn) / d + 4
  return [h * 60, s, l]
}

function hslToRgb([h, s, l]) {
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2
  const seg = Math.floor(h / 60) % 6
  const table = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]]
  const [r, g, b] = table[seg]
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)]
}

/** Rotate a hue by `delta` degrees, keeping saturation and lightness. */
function shiftHue(rgb, delta) {
  const [h, s, l] = rgbToHsl(rgb)
  return hslToRgb([(h + delta + 360) % 360, s, l])
}

// ---------------------------------------------------------------------------
// Source analysis
// ---------------------------------------------------------------------------

/**
 * The dominant saturated hue in the sheet — the shirt. The sheets are dark and
 * moody, so the top colours are the background shadow and the skin; the shirt
 * is the biggest *saturated* cluster. Returns the cluster's mean HSL.
 */
function dominantShirtHue({ width, height, rgba }) {
  const buckets = new Map()
  for (let i = 0; i < width * height; i++) {
    if (rgba[i * 4 + 3] < 200) continue
    const rgb = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]
    const [h, s, l] = rgbToHsl(rgb)
    if (s < 0.25 || l < 0.08 || l > 0.75) continue
    const key = Math.round(h / 8) * 8
    const bucket = buckets.get(key) ?? { count: 0, h: 0, s: 0, l: 0 }
    bucket.count++
    bucket.h += h; bucket.s += s; bucket.l += l
    buckets.set(key, bucket)
  }
  if (buckets.size === 0) throw new Error('no saturated pixels found — is this a character sheet?')
  const best = [...buckets.values()].sort((a, b) => b.count - a.count)[0]
  return {
    h: best.h / best.count,
    s: best.s / best.count,
    l: best.l / best.count,
  }
}

const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v))

/**
 * Repaint the pixels of one hue band in the target colour, keeping the
 * shading: the hue becomes the target's, the saturation is scaled to the
 * target's, and the lightness shifts by the difference between the two
 * colours' lightness — so the folds, highlights and shadows survive.
 */
function recolourBand(image, band, targetRgb, tolerance = 18, filter = {}) {
  const { width, height, rgba } = image
  const { minS = 0.18, maxS = 1, minL = 0.05, maxL = 0.85 } = filter
  const [targetH, targetS, targetL] = rgbToHsl(targetRgb)
  let changed = 0
  for (let i = 0; i < width * height; i++) {
    if (rgba[i * 4 + 3] < 128) continue
    const rgb = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]]
    const [h, s, l] = rgbToHsl(rgb)
    if (s < minS || s > maxS || l < minL || l > maxL) continue
    let diff = Math.abs(h - band.h)
    if (diff > 180) diff = 360 - diff
    if (diff > tolerance) continue
    const newS = clamp(s * (targetS / Math.max(band.s, 0.01)))
    const newL = clamp(l + (targetL - band.l))
    const [r, g, b] = hslToRgb([targetH, newS, newL])
    rgba[i * 4] = r; rgba[i * 4 + 1] = g; rgba[i * 4 + 2] = b
    changed++
  }
  return changed
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const out = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, '')
    out[key] = argv[i + 1]
  }
  return out
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const from = args.from
  const to = args.to
  if (!from || !to) {
    console.error('usage: node scripts/generate-character.mjs --from <base> --to <base> [--shirt "#rrggbb"] [--hair "#rrggbb"]')
    process.exit(1)
  }
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const outDir = resolve(root, args.out ?? 'public/sprites/characters')

  const shirtRgb = args.shirt ? hexToRgb(args.shirt) : null
  const hairRgb = args.hair ? hexToRgb(args.hair) : null

  for (const facing of FACINGS) {
    const srcPath = join(root, 'public/sprites/characters', `${from}-${facing}.png`)
    if (!existsSync(srcPath)) {
      console.error(`missing source sheet: ${srcPath}`)
      process.exit(1)
    }
    const image = decodePng(readFileSync(srcPath))

    const shirtBand = dominantShirtHue(image)
    if (shirtRgb) {
      recolourBand(image, shirtBand, shirtRgb)
    }
    if (hairRgb) {
      // Hair is the brown band: warm hues, mid lightness, well saturated.
      // Repaint it too, so a new character does not share the source's head.
      const hairBand = { h: 30, s: 0.45, l: 0.25 }
      recolourBand(image, hairBand, hairRgb, 22, { minS: 0.35, maxS: 1, minL: 0.08, maxL: 0.45 })
    }

    mkdirSync(outDir, { recursive: true })
    const outPath = join(outDir, `${to}-${facing}.png`)
    writeFileSync(outPath, encodePng(image))
    console.log(`wrote ${outPath} (${image.width}x${image.height})`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main()
}

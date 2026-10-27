#!/usr/bin/env node
/**
 * generate-room-ai.mjs — room background art from an image model.
 *
 * WHAT THIS DOES
 * The office's rooms are drawn on top of a background image. The main
 * office has shipped art (public/rooms/office-day.png / office-night.png)
 * that was generated with an image model — scripts/generate-office-bg.mjs
 * still holds the original call. This script is the same idea, generalised:
 * it asks the model for a room in the main office's visual language, then
 * brings the result back onto the room contract:
 *
 *   - exactly 1508 x 1126 px (the main office's canvas), so the app's
 *     `background-size: cover` and the sprite overlay behave the same in
 *     every room;
 *   - an INDEXED png with a small palette, because public/ has a hard size
 *     budget (a raw RGBA render of this canvas is ~2 MB, the indexed one
 *     ~120 KB);
 *   - a day and a night variant of the same room;
 *   - an anchors file, the layout contract src/rooms.ts positions the
 *     furniture and the characters by.
 *
 * The offline twin of this script is scripts/generate-room-art.mjs, which
 * draws the same room without an API key. Both write the same files, so
 * either can produce the art.
 *
 * THE PROMPT
 * The style block below is copied from the prompt that produced the shipped
 * main office art: top-down pixel art, 16-bit, GTA 1 / GTA 2 overhead view,
 * dark and moody, no people. Each room adds its own content. The prompts
 * are also written to /tmp/data-lab-prompts.txt so they can be reviewed and
 * tweaked without reading this file.
 *
 * CLI
 *   node scripts/generate-room-ai.mjs                       # data-lab, 1 candidate
 *   node scripts/generate-room-ai.mjs --candidates 3        # try 3, pick the best
 *   node scripts/generate-room-ai.mjs --pick 1              # take candidate 1
 *   node scripts/generate-room-ai.mjs --keep-raw /tmp/raw    # keep the model output
 *   node scripts/generate-room-ai.mjs --verify               # re-read what was written
 *   node scripts/generate-room-ai.mjs --from-file art.png    # process a local image
 *   node scripts/generate-room-ai.mjs --help
 *
 * The script needs REPLICATE_API_TOKEN (a .env file in the repo root is
 * read as well). Without it the script explains what to set and exits — it
 * never makes a network call it cannot pay for.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { join, resolve, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { config } from 'dotenv'
import { decodePng, coverResize } from './lib/png.mjs'
import { encodeIndexedPng, reduceToPalette } from './lib/indexed-png.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

config({ path: join(ROOT, '.env'), quiet: true })

// --- the contract ---------------------------------------------------------

const CANVAS = { width: 1508, height: 1126 }
const PALETTE_SIZE = 64          // colours in the indexed png
const ASPECT_RATIO = '4:3'       // the room canvas' aspect
const MODEL = 'google/nano-banana-pro'

// --- the prompt -----------------------------------------------------------

/**
 * The visual language of the shipped main office art. Everything a room
 * prompt says has to sit inside this block, or the rooms stop looking like
 * one building.
 */
const STYLE = [
  'top-down birds eye view pixel art interior',
  '16-bit retro game style',
  'GTA 1 and GTA 2 style overhead view',
  'chunky clean pixels, no anti-aliasing, no gradients',
  'moody dark lighting, deep shadows, strong vignette in the corners',
  'warm amber pools of light against cool teal screen glow',
  'game asset, indie game, seamless room interior',
  'no people, no characters, no readable text, no watermark',
].join(', ')

/**
 * The rooms this script knows how to ask for. `content` is what the room
 * contains; `anchors` is the layout contract (percent of the room box) that
 * src/rooms.ts positions furniture and characters by — the model cannot be
 * asked to hit these exactly, so they are design values.
 */
const ROOMS = {
  'data-lab': {
    file: 'data-lab.png',
    content: {
      day: [
        'a dark data engineering lab room inside a software company',
        'dark blue-grey industrial tile floor with a visible grid and subtle grime',
        'steel back wall with a lower cable tray of bundled cables',
        'a large wall-mounted pipeline dashboard screen showing cyan chart lines and small status squares',
        'a second smaller wall screen with scrolling log lines',
        'a row of three tall server racks along the left wall with vent slats and tiny aqua and amber LEDs',
        'a floor standing UPS unit with coiled cables beside it',
        'four steel lab benches spread across the middle of the room, each with two computer monitors glowing teal, a keyboard, a mug and cables',
        'a whiteboard on castors standing in the aisle',
        'stacked data crates and a wooden pallet on the right side',
        'a rolling ladder, a standing fan, taped floor cable runs',
        'a wall clock and a fire extinguisher on the right wall',
        'a strip of windows along the right wall with cool daylight coming in',
        'soft warm overhead lamp pools on the floor',
      ].join(', '),
      night: [
        'the same data engineering lab room at night',
        'the room is almost black, the monitor screens and the server rack LEDs are the main light source',
        'cyan light pools on the desks and the floor around the benches',
        'one warm lamp pool over the aisle',
        'blinking aqua, amber and red LEDs on the server racks',
        'the wall dashboard screen is the brightest thing in the room',
        'stronger vignette, deeper shadows, the crate stack barely visible',
        'a few small red standby lights on the UPS unit',
      ].join(', '),
    },
    anchors: {
      'lab-desk-1': { x: 30, y: 38, kind: 'bench' },
      'lab-desk-2': { x: 58, y: 28.5, kind: 'bench' },
      'lab-desk-3': { x: 70, y: 46.5, kind: 'bench' },
      'lab-desk-4': { x: 44, y: 54.5, kind: 'bench' },
      'lab-stand-1': { x: 51, y: 44, kind: 'standing' },
      'lab-door': { x: 50, y: 92, kind: 'door' },
      'lab-whiteboard': { x: 46, y: 15, kind: 'hotspot' },
      'lab-warehouse': { x: 16, y: 50, kind: 'hotspot' },
    },
    /** Where a character stands when it sits at a bench: in front of it. */
    spots: {
      'lab-desk-1': { x: 30, y: 44 },
      'lab-desk-2': { x: 58, y: 34.5 },
      'lab-desk-3': { x: 70, y: 52.5 },
      'lab-desk-4': { x: 44, y: 60.5 },
    },
  },
}

/**
 * The prompt for one phase of one room. A room's content is wrapped in the
 * shared style block, so a new room only has to describe what is IN it.
 */
export function roomPrompt(roomId, phase = 'day') {
  const room = ROOMS[roomId]
  if (!room) throw new Error(`unknown room "${roomId}"`)
  const content = room.content[phase] ?? room.content.day
  return `${STYLE}, ${content}`
}

// --- the model ------------------------------------------------------------

/** Pull the image bytes out of whatever shape Replicate returned. */
async function toBuffer(output) {
  if (typeof output === 'string') {
    const res = await fetch(output)
    return Buffer.from(await res.arrayBuffer())
  }
  if (typeof output?.url === 'function') {
    const res = await fetch(await output.url())
    return Buffer.from(await res.arrayBuffer())
  }
  if (typeof output?.[Symbol.asyncIterator] === 'function') {
    const chunks = []
    for await (const chunk of output) chunks.push(chunk)
    return Buffer.concat(chunks)
  }
  if (Buffer.isBuffer(output)) return output
  throw new Error('the model returned an image in an unexpected shape')
}

async function generateOne(replicate, prompt) {
  const output = await replicate.run(MODEL, {
    input: {
      prompt,
      aspect_ratio: ASPECT_RATIO,
      output_format: 'png',
      safety_filter_level: 'block_only_high',
      number_of_images: 1,
    },
  })
  return toBuffer(Array.isArray(output) ? output[0] : output)
}

// --- the post-processing --------------------------------------------------

/**
 * Model output -> the room contract: the exact canvas, an indexed png with
 * a small palette, and the file size the public/ budget can afford.
 */
function processToRoomArt(buffer) {
  const source = decodePng(buffer)
  const sized = coverResize(source, CANVAS.width, CANVAS.height)
  const reduced = reduceToPalette(sized, PALETTE_SIZE)
  const png = encodeIndexedPng(reduced)
  return { png, reduced }
}

/** Read a written file back and check it against what we meant to write. */
function verifyFile(path, expected) {
  const back = decodePng(readFileSync(path))
  if (back.width !== expected.width || back.height !== expected.height) {
    throw new Error(`${path}: size changed on the way back`)
  }
  for (let p = 0; p < expected.indices.length; p++) {
    const c = expected.palette[expected.indices[p]]
    const i = p * 4
    if (back.rgba[i] !== c[0] || back.rgba[i + 1] !== c[1] || back.rgba[i + 2] !== c[2]) {
      throw new Error(`${path}: pixel ${p} changed on the way back`)
    }
  }
}

// --- the CLI --------------------------------------------------------------

function parseArgs(argv) {
  const args = {
    room: 'data-lab',
    out: 'public/rooms',
    candidates: 1,
    pick: null,
    keepRaw: null,
    verify: false,
    fromFile: null,
    fromFileDay: null,
    fromFileNight: null,
    phase: 'both',
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--room') args.room = argv[++i]
    else if (arg === '--out') args.out = argv[++i]
    else if (arg === '--candidates') args.candidates = Math.max(1, Number(argv[++i]) || 1)
    else if (arg === '--pick') args.pick = Number(argv[++i])
    else if (arg === '--keep-raw') args.keepRaw = argv[++i]
    else if (arg === '--verify') args.verify = true
    else if (arg === '--from-file') args.fromFile = argv[++i]
    else if (arg === '--from-file-day') args.fromFileDay = argv[++i]
    else if (arg === '--from-file-night') args.fromFileNight = argv[++i]
    else if (arg === '--phase') args.phase = argv[++i]
    else if (arg === '--print-prompts') args.printPrompts = true
    else if (arg === '--help' || arg === '-h') args.help = true
    else {
      console.error(`generate-room-ai: unknown argument "${arg}"`)
      process.exit(1)
    }
  }
  return args
}

const HELP = `generate-room-ai.mjs — room background art from an image model

  node scripts/generate-room-ai.mjs                     the data lab, one candidate
  node scripts/generate-room-ai.mjs --candidates 3      three candidates, pick the best
  node scripts/generate-room-ai.mjs --pick 1            take candidate 1 as it is
  node scripts/generate-room-ai.mjs --keep-raw DIR       keep the model's own output
  node scripts/generate-room-ai.mjs --out DIR            write somewhere else
  node scripts/generate-room-ai.mjs --phase day|night|both
  node scripts/generate-room-ai.mjs --from-file art.png  process a local image, no API key
  node scripts/generate-room-ai.mjs --verify            re-read every file after writing
`

/** Write the anchors file: the layout contract between the art and the app. */
function writeAnchors(outDir, roomId, source) {
  const room = ROOMS[roomId]
  const anchors = { ...room.anchors }
  for (const [id, spot] of Object.entries(room.spots ?? {})) {
    anchors[`spot-${id}`] = { ...spot, kind: 'standing' }
  }
  const file = join(outDir, `${roomId}.anchors.json`)
  writeFileSync(file, JSON.stringify({
    room: roomId,
    source,
    note: 'Layout anchors in percent of the room box. The image model cannot hit ' +
      'them exactly, so these are the design values the art is composed around.',
    canvas: CANVAS,
    anchors,
  }, null, 2) + '\n')
  return file
}

/** One phase: generate N candidates, process them, keep the best one. */
async function runPhase(replicate, args, room, phase, outDir) {
  const prompt = roomPrompt(args.room, phase)
  const fromFile = phase === 'day'
    ? (args.fromFileDay ?? args.fromFile)
    : (args.fromFileNight ?? args.fromFile)

  const candidates = []
  for (let i = 0; i < args.candidates; i++) {
    let raw
    if (fromFile) {
      if (!existsSync(fromFile)) {
        throw new Error(`--from-file: ${fromFile} does not exist`)
      }
      raw = readFileSync(fromFile)
    } else {
      process.stdout.write(`generating ${args.room} ${phase} candidate ${i + 1}/${args.candidates}... `)
      raw = await generateOne(replicate, prompt)
    }
    if (args.keepRaw && !fromFile) {
      mkdirSync(args.keepRaw, { recursive: true })
      const rawPath = join(args.keepRaw, `${args.room}-${phase}-${i}.png`)
      writeFileSync(rawPath, raw)
    }
    const { png, reduced } = processToRoomArt(raw)
    candidates.push({ png, reduced, index: i })
    console.log(`${(png.length / 1024).toFixed(0)} KB`)
  }

  // Deterministic pick: the smallest file (the flattest, cleanest image
  // compresses best), ties broken by the lower candidate index.
  let chosen
  if (args.pick !== null) {
    chosen = candidates[args.pick]
    if (!chosen) throw new Error(`--pick ${args.pick}: there are only ${candidates.length} candidates`)
  } else {
    chosen = candidates.reduce((best, c) => (c.png.length < best.png.length ? c : best))
  }

  const file = join(outDir, phase === 'day' ? room.file : room.file.replace(/\.png$/, '-night.png'))
  writeFileSync(file, chosen.png)
  if (args.verify) verifyFile(file, chosen.reduced)
  console.log(
    `wrote ${file} (${CANVAS.width}x${CANVAS.height}, ${chosen.reduced.palette.length} colours, ` +
    `${(chosen.png.length / 1024).toFixed(0)} KB, candidate ${chosen.index + 1})`
  )
  return file
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log(HELP)
    return
  }

  const room = ROOMS[args.room]
  if (!room) {
    console.error(`generate-room-ai: unknown room "${args.room}" (known: ${Object.keys(ROOMS).join(', ')})`)
    process.exit(1)
  }

  const outDir = resolve(ROOT, args.out)
  mkdirSync(outDir, { recursive: true })

  if (args.printPrompts) {
    for (const phase of ['day', 'night']) {
      console.log(`--- ${args.room} ${phase} ---`)
      console.log(roomPrompt(args.room, phase))
      console.log()
    }
    return
  }

  // The offline path: a local image in, the room art out. No token, no
  // network, no model.
  const offline = Boolean(args.fromFile || args.fromFileDay || args.fromFileNight)

  let replicate = null
  if (!offline) {
    const token = process.env.REPLICATE_API_TOKEN
    if (!token) {
      console.error(
        'generate-room-ai: REPLICATE_API_TOKEN is not set.\n' +
        '  The image model is paid per run, so the script stops here instead of guessing.\n' +
        '  Set it in the environment or in a .env file in the repo root:\n' +
        '      REPLICATE_API_TOKEN=r8_...\n' +
        '  Or skip the model entirely and use the offline generator, which needs no key:\n' +
        '      npm run generate-room-art\n' +
        '  Or process an image you already have:\n' +
        '      node scripts/generate-room-ai.mjs --from-file my-art.png'
      )
      process.exit(1)
    }
    try {
      const { default: Replicate } = await import('replicate')
      replicate = new Replicate({ auth: token })
    } catch (err) {
      console.error(
        'generate-room-ai: the "replicate" package is not installed.\n' +
        `  (${err.message})\n` +
        '  Install it with: npm install replicate dotenv'
      )
      process.exit(1)
    }
  }

  const phases = args.phase === 'both' ? ['day', 'night'] : [args.phase]
  for (const phase of phases) {
    await runPhase(replicate, args, room, phase, outDir)
  }

  const anchors = writeAnchors(outDir, args.room, offline ? 'ai-offline-file' : 'ai')
  console.log(`wrote ${anchors}`)
  console.log('generate-room-ai: done')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(err => {
    console.error(`generate-room-ai: ${err.message}`)
    process.exit(1)
  })
}

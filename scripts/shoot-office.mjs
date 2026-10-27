#!/usr/bin/env node
/**
 * Drive the office in a headless browser and take pictures of it.
 *
 *   node scripts/shoot-office.mjs [--url http://127.0.0.1:3334] [--out /tmp/shots]
 *
 * It opens the office in ?sim mode (the office fills itself with fake
 * workers), walks the room sidebar, and saves one screenshot per room plus
 * the browser console errors. It is the check that the room art, the sprite
 * furniture and the characters line up.
 */

import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}

const base = arg('url', 'http://127.0.0.1:3334')
const outDir = resolve(arg('out', '/tmp/office-shots'))
const rooms = (arg('rooms', '') || '').split(',').filter(Boolean)

mkdirSync(outDir, { recursive: true })

// Chromium's sandbox needs a kernel namespace it may not have in a
// container; OFFICIO_SHOOT_NO_SANDBOX=1 turns it off (only if asked for).
const launchArgs = process.env.OFFICIO_SHOOT_NO_SANDBOX === '1' ? ['--no-sandbox'] : []
const browser = await chromium.launch({ args: launchArgs })
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })

const errors = []
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))

await page.goto(`${base}/?sim`, { waitUntil: 'networkidle' })
// Let the simulation bring its people in
await page.waitForTimeout(9000)

const buttons = await page.locator('.room-sidebar-btn').all()
const names = []
for (const b of buttons) {
  names.push((await b.locator('.sidebar-label').textContent())?.trim() ?? '?')
}
console.log('sidebar rooms:', names.join(' | '))

const wanted = rooms.length ? rooms : names
for (let i = 0; i < buttons.length; i++) {
  const label = names[i]
  if (!wanted.includes(label)) continue
  await buttons[i].click()
  await page.waitForTimeout(1200)
  const file = join(outDir, `${String(i).padStart(2, '0')}-${label.replace(/\s+/g, '-').toLowerCase()}.png`)
  await page.screenshot({ path: file })
  const chars = await page.locator('.character-wrapper').count()
  const furn = await page.locator('.furniture-item').count()
  const namesOnScreen = await page.locator('.char-name, .char-project, .char-needs-you, .char-error').allTextContents()
  console.log(`${label.padEnd(14)} → ${file}  characters=${chars} furniture=${furn} labels=${JSON.stringify(namesOnScreen.slice(0, 8))}`)
}

if (errors.length) {
  console.log('\nconsole errors:')
  for (const e of errors.slice(0, 20)) console.log('  ' + e)
} else {
  console.log('\nno console errors')
}

await browser.close()

#!/usr/bin/env node
/**
 * Visual QA capture tool for The Endless Garden.
 *
 * Starts a Vite dev server in-process (unless --url is given), opens the garden in
 * headless Chromium on the real GPU (ANGLE/D3D11 on Windows, falls back to SwiftShader),
 * waits for every subsystem to report ready, and saves PNG screenshots plus a JSON
 * report (renderer stats, console errors).
 *
 * Everything stays inside the project: browsers live in node_modules (PLAYWRIGHT_BROWSERS_PATH=0),
 * temp files in ./.tmp, output in ./tests/screenshots.
 *
 * Usage:
 *   node scripts/capture.mjs --time 18.8 --name sunset
 *   node scripts/capture.mjs --tour                       # dawn → night series
 *   node scripts/capture.mjs --time 23 --cam 0,0,70,-2 --quality high --name night-high
 *   node scripts/capture.mjs --time 12 --only atmosphere,terrain --name sky-test
 *   node scripts/capture.mjs --time 21 --fps 6 --uncapped  # measure frame rate
 *
 * Options:
 *   --time <h>          hour of day (default 17.4)
 *   --times a,b,c       several hours on the same page (one image each)
 *   --tour              predefined times across the whole day
 *   --name <label>      output file base name (default "shot")
 *   --out <dir>         output folder (default tests/screenshots)
 *   --quality <q>       low | medium | high | ultra (default high)
 *   --cam x,z,yaw,pitch[,height]   camera pose (degrees)
 *   --mode cinematic    start in cinematic mode
 *   --only a,b          mount only these scene subsystems
 *   --query "k=v&k2=v2" extra query parameters
 *   --width/--height    viewport (default 1280x720)
 *   --wait <ms>         max wait for readiness (default 60000)
 *   --settle <ms>       extra wait after readiness (default 1200)
 *   --fps <seconds>     sample the frame rate for N seconds before the screenshot
 *   --uncapped          disable vsync/frame-rate limit (raw throughput)
 *   --igpu              stay on the integrated GPU (default: discrete GPU on dual-GPU laptops)
 *   --world <w>         garden | inverted: start settled in that dimension
 *   --worldts a,b,c     shots with the dimension transition pinned at a, b, c seconds (from the
 *                       starting world toward the other; labels <name>-w<t>; uses --time)
 *
 *   --dgpu              never fall back to the integrated GPU for this capture
 *
 * Only a few QA browsers render at once (scripts/lib/gpuSlot.mjs: 2 discrete + 1 integrated).
 *   --ui                keep the interface visible (hidden by default)
 *   --url <base>        use an already running server instead of starting one
 */
import path from 'node:path'
import fs from 'node:fs'
import process from 'node:process'
import { acquireGpuSlot } from './lib/gpuSlot.mjs'

const root = path.resolve(import.meta.dirname, '..')
const tmp = path.join(root, '.tmp')
fs.mkdirSync(tmp, { recursive: true })
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'
process.env.TEMP = tmp
process.env.TMP = tmp
process.env.TMPDIR = tmp

// ---------------------------------------------------------------- args
const argv = process.argv.slice(2)
const args = {}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (!a.startsWith('--')) continue
  const key = a.slice(2)
  const next = argv[i + 1]
  if (next === undefined || next.startsWith('--')) args[key] = true
  else {
    args[key] = next
    i++
  }
}

const TOUR = [
  ['04-predawn', 4.9],
  ['05-dawn', 5.45],
  ['06-sunrise', 6.05],
  ['09-morning', 9.0],
  ['13-afternoon', 13.5],
  ['17-golden', 17.25],
  ['18-sunset', 18.7],
  ['19-afterglow', 19.35],
  ['20-twilight', 20.15],
  ['23-night', 23.0],
]

let times
if (typeof args.worldts === 'string') {
  const hour = args.time !== undefined ? Number(args.time) : 17.4
  times = args.worldts.split(',').map((t) => [`${args.name ?? 'shot'}-w${t}`, hour, Number(t)])
} else if (args.tour) times = TOUR
else if (typeof args.times === 'string')
  times = args.times.split(',').map((t) => [`${args.name ?? 'shot'}-${t}`, Number(t)])
else times = [[args.name ?? 'shot', args.time !== undefined ? Number(args.time) : 17.4]]

const outDir = path.resolve(root, typeof args.out === 'string' ? args.out : 'tests/screenshots')
if (!outDir.startsWith(root)) {
  console.error('Refusing to write outside the project:', outDir)
  process.exit(2)
}
fs.mkdirSync(outDir, { recursive: true })

const width = Number(args.width ?? 1280)
const height = Number(args.height ?? 720)
const waitMs = Number(args.wait ?? 60000)
const settleMs = Number(args.settle ?? 1200)
const fpsSeconds = args.fps ? Number(args.fps) : 0

function buildQuery(hour, pin) {
  const q = new URLSearchParams()
  if (typeof args.world === 'string') q.set('world', args.world)
  if (pin !== undefined) q.set('worldt', String(pin))
  q.set('capture', '1')
  q.set('freeze', '1')
  q.set('time', String(hour))
  q.set('quality', typeof args.quality === 'string' ? args.quality : 'high')
  if (!args.ui) q.set('ui', '0')
  if (typeof args.cam === 'string') q.set('cam', args.cam)
  if (typeof args.mode === 'string') q.set('mode', args.mode)
  if (typeof args.only === 'string') q.set('only', args.only)
  q.set('audio', '0')
  let s = q.toString()
  if (typeof args.query === 'string') s += '&' + args.query.replace(/^[?&]/, '')
  return s
}

// ---------------------------------------------------------------- server
let server = null
// Each capture run gets its own dependency cache so parallel runs never race on
// node_modules/.vite (removed again on exit).
const viteCacheDir = path.join(tmp, `vite-cache-${process.pid}`)
let baseUrl = typeof args.url === 'string' ? args.url.replace(/\/$/, '') : null
if (!baseUrl) {
  const { createServer } = await import('vite')
  server = await createServer({
    root,
    cacheDir: viteCacheDir,
    logLevel: 'warn',
    clearScreen: false,
    server: { port: 5300 + Math.floor(Math.random() * 600), strictPort: false, host: '127.0.0.1' },
  })
  await server.listen()
  baseUrl = (server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5173/').replace(/\/$/, '')
}

// ---------------------------------------------------------------- browser
// GPU slot: frame-rate measurements (--fps) always use the discrete GPU; plain visual captures
// take the integrated GPU when both discrete slots are busy (--dgpu forces the discrete one).
const pools = args.igpu ? ['igpu'] : args.fps || args.dgpu ? ['dgpu'] : ['dgpu', 'igpu']
const slot = await acquireGpuSlot(root, 'capture ' + (args.name ?? ''), pools)
const { chromium } = await import('playwright-core')
// --force_high_performance_gpu: on dual-GPU laptops render on the discrete GPU (e.g. the
// RTX 2050 instead of the integrated Radeon); ignored on single-GPU systems. --igpu opts out.
const gpuArgs = ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization']
if (slot.pool === 'dgpu') gpuArgs.push('--force_high_performance_gpu')
if (args.uncapped) gpuArgs.push('--disable-gpu-vsync', '--disable-frame-rate-limit')
let browser
try {
  browser = await chromium.launch({ headless: true, args: gpuArgs })
} catch (e) {
  console.warn('GPU launch failed, falling back to SwiftShader:', String(e).slice(0, 200))
  browser = await chromium.launch({ headless: true, args: ['--enable-unsafe-swiftshader'] })
}

const report = { baseUrl, width, height, shots: [] }
const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })
const page = await context.newPage()
report.gpu = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2')
  const ext = gl && gl.getExtension('WEBGL_debug_renderer_info')
  return gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : 'no WebGL2'
})
console.log('GPU:', report.gpu)
const logs = []
page.on('console', (msg) => {
  const type = msg.type()
  const text = msg.text()
  // known third-party deprecation notice from @react-three/fiber internals
  if (text.includes('THREE.Clock: This module has been deprecated')) return
  if (type === 'error' || type === 'warning') logs.push(`[${type}] ${text}`)
})
page.on('pageerror', (err) => logs.push(`[pageerror] ${err.message}`))

async function waitReady() {
  const start = Date.now()
  while (Date.now() - start < waitMs) {
    const state = await page.evaluate(() => (window.__garden ? { ready: window.__garden.ready, systems: window.__garden.systems, frame: window.__garden.frame } : null)).catch(() => null)
    if (state?.ready) return { ok: true, waited: Date.now() - start, state }
    await page.waitForTimeout(250)
  }
  const state = await page.evaluate(() => (window.__garden ? { systems: window.__garden.systems, frame: window.__garden.frame } : null)).catch(() => null)
  return { ok: false, waited: Date.now() - start, state }
}

let exitCode = 0
try {
  let first = true
  for (const [label, hour, pin] of times) {
    const t0 = Date.now()
    if (first) {
      const url = `${baseUrl}/?${buildQuery(hour, pin)}`
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
      first = false
    } else if (pin !== undefined) {
      await page.evaluate((t) => window.__garden?.world?.pin(t), pin)
    } else {
      await page.evaluate((h) => window.__garden?.setTime(h), hour)
    }
    const ready = await waitReady()
    if (!ready.ok) {
      console.warn(`[${label}] not ready after ${waitMs} ms:`, JSON.stringify(ready.state))
      exitCode = 1
    }
    await page.waitForTimeout(settleMs)
    let fps = null
    if (fpsSeconds > 0) {
      const f0 = await page.evaluate(() => window.__garden?.frame ?? 0)
      await page.waitForTimeout(fpsSeconds * 1000)
      const f1 = await page.evaluate(() => window.__garden?.frame ?? 0)
      fps = Math.round(((f1 - f0) / fpsSeconds) * 10) / 10
    }
    const info = await page.evaluate(() => window.__garden?.info ?? null)
    const file = path.join(outDir, `${label}.png`)
    await page.screenshot({ path: file, type: 'png' })
    const shot = { label, hour, file: path.relative(root, file), ms: Date.now() - t0, ready: ready.ok, fps, info }
    report.shots.push(shot)
    console.log(`saved ${shot.file}  (hour ${hour}, ${shot.ms} ms${fps ? `, ${fps} fps` : ''}, calls ${info?.calls ?? '?'}, tris ${info?.triangles ?? '?'})`)
  }
} catch (e) {
  console.error('capture failed:', e)
  exitCode = 1
} finally {
  const uniqueLogs = [...new Set(logs)]
  report.logs = uniqueLogs
  const tag = typeof args.name === 'string' ? args.name : args.tour ? 'tour' : 'shot'
  fs.writeFileSync(path.join(outDir, `${tag}.report.json`), JSON.stringify(report, null, 2))
  if (uniqueLogs.length) {
    console.log(`\n${uniqueLogs.length} console warning/error message(s):`)
    for (const l of uniqueLogs.slice(0, 40)) console.log('  ' + l.slice(0, 500))
  } else {
    console.log('no console warnings or errors')
  }
  await browser.close().catch(() => {})
  if (server) await server.close().catch(() => {})
  if (viteCacheDir.startsWith(tmp)) fs.rmSync(viteCacheDir, { recursive: true, force: true })
}
process.exit(exitCode)

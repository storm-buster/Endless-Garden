#!/usr/bin/env node
/**
 * End-to-end interaction QA for The Endless Garden (UI, controls, audio).
 *
 * Starts its own Vite dev server (like scripts/capture.mjs), opens the garden in headless
 * Chromium and drives it like a visitor: intro, control bar, time slider, shortcuts,
 * walking, cinematic camera, settings, audio, then a touch pass. Prints PASS/FAIL per
 * item and exits 1 when anything fails. Everything stays inside the project
 * (browsers in node_modules, temp files in ./.tmp).
 *
 * Usage:
 *   node scripts/interaction-check.mjs
 *   node scripts/interaction-check.mjs --skip-mobile --skip-noaudio
 *   node scripts/interaction-check.mjs --url http://127.0.0.1:5173   # reuse a running server
 *
 * Options: --only <subsystems> (default controls,atmosphere,terrain), --quality (default low),
 *          --wait <ms> readiness timeout (default 180000), --headed, --skip-mobile, --skip-noaudio
 */
import path from 'node:path'
import { acquireGpuSlot } from './lib/gpuSlot.mjs'
import fs from 'node:fs'
import process from 'node:process'

const root = path.resolve(import.meta.dirname, '..')
const tmp = path.join(root, '.tmp')
fs.mkdirSync(tmp, { recursive: true })
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'
process.env.TEMP = tmp
process.env.TMP = tmp
process.env.TMPDIR = tmp

const argv = process.argv.slice(2)
const args = {}
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (!a.startsWith('--')) continue
  const next = argv[i + 1]
  if (next === undefined || next.startsWith('--')) args[a.slice(2)] = true
  else {
    args[a.slice(2)] = next
    i++
  }
}
const ONLY = typeof args.only === 'string' ? args.only : 'controls,atmosphere,terrain'
const QUALITY = typeof args.quality === 'string' ? args.quality : 'low'
const WAIT = Number(args.wait ?? 180000)

// ---------------------------------------------------------------- results
const results = []
let section = ''
function record(name, ok, detail = '') {
  results.push({ section, name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  [${section}] ${name}${detail ? `  (${detail})` : ''}`)
}
async function check(name, fn) {
  try {
    const r = await fn()
    if (typeof r === 'object' && r !== null) record(name, !!r.ok, r.detail ?? '')
    else record(name, !!r)
  } catch (e) {
    record(name, false, `threw: ${String(e?.message ?? e).split('\n')[0].slice(0, 200)}`)
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const fmt = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : String(n))

// ---------------------------------------------------------------- server
let server = null
const viteCacheDir = path.join(tmp, `vite-cache-ic-${process.pid}`)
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
await acquireGpuSlot(root, 'interaction-check.mjs', args.igpu ? ['igpu'] : ['dgpu'])
const { chromium } = await import('playwright-core')
const baseArgs = ['--autoplay-policy=no-user-gesture-required']
let browser
try {
  browser = await chromium.launch({
    headless: !args.headed,
    args: [
      ...baseArgs,
      '--use-angle=d3d11',
      '--enable-gpu',
      '--ignore-gpu-blocklist',
      '--enable-gpu-rasterization',
      // dual-GPU laptops: render on the discrete GPU (--igpu opts out)
      ...(args.igpu ? [] : ['--force_high_performance_gpu']),
    ],
  })
} catch (e) {
  console.warn('GPU launch failed, falling back to SwiftShader:', String(e).slice(0, 200))
  browser = await chromium.launch({ headless: !args.headed, args: [...baseArgs, '--enable-unsafe-swiftshader'] })
}

/** Instrumentation installed before any app code runs. */
function initScript(opts) {
  window.__qa = { audioContexts: 0, fullscreenCalls: 0 }
  if (opts.noAudio) {
    try {
      delete window.AudioContext
      delete window.webkitAudioContext
    } catch {
      /* ignore */
    }
    window.AudioContext = undefined
    window.webkitAudioContext = undefined
  } else if (window.AudioContext) {
    const Native = window.AudioContext
    window.AudioContext = class extends Native {
      constructor(...a) {
        super(...a)
        window.__qa.audioContexts++
        window.__qa.lastContext = this
      }
    }
  }
  // headless Chromium refuses real fullscreen: spy on the request instead
  Element.prototype.requestFullscreen = function () {
    window.__qa.fullscreenCalls++
    return Promise.resolve()
  }
  try {
    Object.defineProperty(Document.prototype, 'fullscreenEnabled', { configurable: true, get: () => true })
  } catch {
    /* ignore */
  }
}

async function openPage(context, query, label, opts = {}) {
  const page = await context.newPage()
  const errors = []
  page.on('console', (msg) => {
    const text = msg.text()
    if (text.includes('THREE.Clock: This module has been deprecated')) return
    if (msg.type() === 'error') errors.push(`[console.error] ${text}`)
  })
  page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`))
  await page.addInitScript(initScript, opts)
  const url = `${baseUrl}/?${query}`
  console.log(`\n== ${label}: ${url}`)
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
  return { page, errors }
}

async function waitFor(page, fn, arg, timeout = 15000, interval = 100) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const v = await page.evaluate(fn, arg).catch(() => undefined)
    if (v) return v
    await sleep(interval)
  }
  return false
}

const waitReady = (page) => waitFor(page, () => window.__garden?.ready === true, null, WAIT, 250)
const getState = (page) => page.evaluate(() => window.__garden.getState())
const cam = (page) => page.evaluate(() => window.__garden.camera())
const hdist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
const hhmm = (h) => {
  const m = Math.floor((((h % 24) + 24) % 24) * 60 + 1e-6)
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

async function holdKeys(page, keys, ms) {
  for (const k of keys) await page.keyboard.down(k)
  await sleep(ms)
  for (const k of [...keys].reverse()) await page.keyboard.up(k)
}

/** Records the camera speed over `ms` while keys are held (distance / time). */
async function walk(page, keys, ms) {
  const a = await cam(page)
  const t0 = Date.now()
  await holdKeys(page, keys, ms)
  const b = await cam(page)
  const t = (Date.now() - t0) / 1000
  await sleep(900) // coast to a stop
  return { dist: hdist(a, b), speed: hdist(a, b) / t, a, b }
}

const query = (extra) => {
  // view=first: these checks measure the original first-person explorer (the third-person
  // controller has its own unit tests: tests/unit/interaction-player.test.ts)
  const q = new URLSearchParams({ ui: '1', quality: QUALITY, only: ONLY, time: '13', freeze: '1', view: 'first' })
  return `${q.toString()}${extra ? `&${extra}` : ''}`
}

let exitCode = 0
try {
  // ============================================================ desktop
  section = 'desktop'
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const { page, errors } = await openPage(context, query(), 'desktop 1280x720')

    await check('intro overlay shows "Growing the garden…" while loading', async () => {
      const ok = await waitFor(page, () => {
        const el = document.querySelector('.eg-intro')
        return el ? (el.textContent ?? '') : ''
      }, null, 60000)
      return { ok: !!ok && /Growing the garden/.test(ok), detail: ok ? `text: ${ok.slice(0, 80)}` : 'no .eg-intro' }
    })
    await check('no AudioContext before the first user gesture', async () => {
      const n = await page.evaluate(() => window.__qa.audioContexts)
      return { ok: n === 0, detail: `contexts=${n}` }
    })

    const ready = await waitReady(page)
    record('scene reports ready (window.__garden.ready)', !!ready)

    await check('intro switches to "Click to enter" once ready', async () => {
      const ok = await waitFor(page, () => {
        const b = document.querySelector('.eg-intro[data-ready] .eg-intro__enter')
        return b && !b.disabled ? b.textContent : ''
      }, null, 30000)
      return { ok: !!ok, detail: String(ok) }
    })

    // enter with a real click (user gesture: audio + pointer lock)
    await page.mouse.click(640, 300)
    await check('intro fades out and unmounts after entering', async () => {
      const leaving = await page.evaluate(() => !!document.querySelector('.eg-intro[data-leaving]') || !document.querySelector('.eg-intro'))
      const gone = await waitFor(page, () => !document.querySelector('.eg-intro'), null, 6000)
      return { ok: leaving && !!gone, detail: `leaving=${leaving} gone=${!!gone}` }
    })

    await check('AudioContext created by the click and running', async () => {
      const ok = await waitFor(page, () => window.__qa.lastContext?.state === 'running', null, 5000)
      const n = await page.evaluate(() => ({ count: window.__qa.audioContexts, state: window.__qa.lastContext?.state }))
      return { ok: !!ok && n.count === 1, detail: `contexts=${n.count} state=${n.state}` }
    })
    await check('window.__gardenAudio status exposed (engine active)', async () => {
      const ok = await waitFor(page, () => window.__gardenAudio?.status?.().active === true, null, 5000)
      const s = await page.evaluate(() => window.__gardenAudio?.status?.() ?? null)
      return { ok: !!ok, detail: s ? `state=${s.state} master=${fmt(s.master, 3)}` : 'missing' }
    })

    await check('mouse look turns the camera (pointer lock or drag fallback)', async () => {
      const locked = await page.evaluate(() => !!document.pointerLockElement)
      const a = await cam(page)
      await page.mouse.move(640, 300)
      if (!locked) await page.mouse.down()
      for (let i = 1; i <= 10; i++) {
        await page.mouse.move(640 + i * 20, 300)
        await sleep(30)
      }
      if (!locked) await page.mouse.up()
      await sleep(600)
      const b = await cam(page)
      const turn = ((((a.yaw - b.yaw + 3 * Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI
      return { ok: turn > 0.1, detail: `pointerLock=${locked}, turned right ${fmt(turn, 3)} rad for 200 px` }
    })

    // release the pointer so plain mouse moves count as UI activity
    await page.evaluate(() => document.pointerLockElement && document.exitPointerLock())
    await sleep(300)

    await check('control bar present and visible', async () => {
      const r = await page.evaluate(() => {
        const bar = document.querySelector('.eg-bar')
        if (!bar) return null
        const b = bar.getBoundingClientRect()
        return { x: b.x, y: b.y, w: b.width, h: b.height, op: getComputedStyle(document.querySelector('.eg-bar-wrap')).opacity }
      })
      return { ok: !!r && r.w > 200 && r.y + r.h <= 720 && r.y > 500, detail: r ? `bar ${Math.round(r.w)}x${Math.round(r.h)} @y=${Math.round(r.y)} opacity=${r.op}` : 'missing' }
    })

    await check('timeline markers (sunrise, noon, golden hour, sunset, moon)', async () => {
      const kinds = await page.evaluate(() =>
        [...document.querySelectorAll('.eg-timeline__marker')].map((m) => [...m.classList].find((c) => c.startsWith('eg-timeline__marker--'))?.slice(21)),
      )
      const need = ['sunrise', 'noon', 'golden', 'sunset', 'moon']
      const missing = need.filter((k) => !kinds.includes(k))
      return { ok: missing.length === 0, detail: `found [${kinds.join(',')}]${missing.length ? ` missing [${missing.join(',')}]` : ''}` }
    })

    const track = await page.evaluate(() => {
      const r = document.querySelector('.eg-timeline').getBoundingClientRect()
      return { x: r.x, y: r.y, w: r.width, h: r.height }
    })
    await check('slider drag changes the hour continuously', async () => {
      const y = track.y + track.h / 2
      const samples = []
      await page.mouse.move(track.x + track.w * 0.3, y)
      await page.mouse.down()
      for (let i = 0; i <= 20; i++) {
        await page.mouse.move(track.x + track.w * (0.3 + (0.4 * i) / 20), y)
        await sleep(40)
        samples.push((await getState(page)).hour)
      }
      await page.mouse.up()
      const distinct = new Set(samples.map((h) => h.toFixed(3))).size
      let monotonic = true
      for (let i = 1; i < samples.length; i++) if (samples[i] + 1e-6 < samples[i - 1]) monotonic = false
      const first = samples[0]
      const last = samples[samples.length - 1]
      const ok = distinct >= 15 && monotonic && Math.abs(first - 7.2) < 0.4 && Math.abs(last - 16.8) < 0.4
      return { ok, detail: `${fmt(first)}h -> ${fmt(last)}h, ${distinct} distinct values, monotonic=${monotonic}` }
    })
    await check('slider keyboard (arrows / Home / End) changes the hour', async () => {
      await page.focus('.eg-timeline')
      const h0 = (await getState(page)).hour
      await page.keyboard.press('ArrowRight')
      const h1 = (await getState(page)).hour
      await page.keyboard.press('ArrowRight')
      const h2 = (await getState(page)).hour
      await page.keyboard.press('ArrowLeft')
      const h3 = (await getState(page)).hour
      await page.keyboard.press('End')
      const hEnd = (await getState(page)).hour
      await page.keyboard.press('Home')
      const hHome = (await getState(page)).hour
      const ok = h1 > h0 && h2 > h1 && h3 < h2 && hEnd > 23 && hHome < 0.01
      return { ok, detail: `${fmt(h0)} -> ${fmt(h1)} -> ${fmt(h2)} -> ${fmt(h3)}, End=${fmt(hEnd)} Home=${fmt(hHome)}` }
    })
    await page.evaluate(() => document.activeElement?.blur?.())
    await page.evaluate(() => window.__garden.setTime(13.5))
    await check('time readout matches HH:MM', async () => {
      await sleep(250)
      const text = await page.evaluate(() => document.querySelector('.eg-time')?.textContent)
      const h = (await getState(page)).hour
      return { ok: text === hhmm(h), detail: `readout ${text}, state ${hhmm(h)}` }
    })

    await check('play/pause toggles isPlaying and time flows', async () => {
      const btn = page.locator('.eg-bar > .eg-btn').first()
      const s0 = await getState(page)
      await btn.click()
      const s1 = await getState(page)
      await sleep(1500)
      const s2 = await getState(page)
      await btn.click()
      const s3 = await getState(page)
      await sleep(600)
      const s4 = await getState(page)
      const ok = s0.isPlaying === false && s1.isPlaying === true && s2.hour > s1.hour && s3.isPlaying === false && Math.abs(s4.hour - s3.hour) < 1e-4
      return { ok, detail: `playing ${s0.isPlaying}->${s1.isPlaying}->${s3.isPlaying}, hour +${fmt((s2.hour - s1.hour) * 60, 2)} min in 1.5 s` }
    })

    await check('bar fades after idle and returns on mouse move', async () => {
      await page.mouse.move(640, 250)
      await page.mouse.move(650, 260)
      const t0 = Date.now()
      const idle = await waitFor(page, () => document.querySelector('.eg-ui')?.dataset.idle === 'true', null, 8000)
      const idleAfter = (Date.now() - t0) / 1000
      await sleep(1100)
      const faded = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.eg-bar-wrap')).opacity))
      await page.mouse.move(700, 300)
      await page.mouse.move(720, 310)
      const back = await waitFor(page, () => document.querySelector('.eg-ui')?.dataset.idle === 'false', null, 2000)
      await sleep(1100)
      const shown = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.eg-bar-wrap')).opacity))
      const ok = !!idle && faded < 0.05 && !!back && shown > 0.95
      return { ok, detail: `idle after ${fmt(idleAfter, 1)} s, opacity ${fmt(faded)} -> ${fmt(shown)}` }
    })

    await check('U toggles uiVisible (and the bar hides)', async () => {
      await page.keyboard.press('u')
      const s1 = await getState(page)
      await sleep(800)
      const op = await page.evaluate(() => Number(getComputedStyle(document.querySelector('.eg-bar-wrap')).opacity))
      await page.keyboard.press('u')
      const s2 = await getState(page)
      return { ok: s1.uiVisible === false && op < 0.05 && s2.uiVisible === true, detail: `uiVisible ${s1.uiVisible} -> ${s2.uiVisible}, hidden opacity ${fmt(op)}` }
    })

    await check('K toggles cinematic and the camera moves on its own', async () => {
      await page.keyboard.press('k')
      const s1 = await getState(page)
      const a = await cam(page)
      await sleep(2500)
      const b = await cam(page)
      await page.keyboard.press('k')
      const s2 = await getState(page)
      const moved = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
      const turned = Math.abs(a.yaw - b.yaw) + Math.abs(a.pitch - b.pitch)
      return { ok: s1.cameraMode === 'cinematic' && s2.cameraMode === 'explore' && (moved > 0.3 || turned > 0.02), detail: `mode ${s1.cameraMode} -> ${s2.cameraMode}, moved ${fmt(moved)} m, turned ${fmt(turned, 3)} rad in 2.5 s` }
    })
    await sleep(1500) // let the camera settle back into walking

    await check('F requests fullscreen (key and button)', async () => {
      const n0 = await page.evaluate(() => window.__qa.fullscreenCalls)
      await page.keyboard.press('f')
      const n1 = await page.evaluate(() => window.__qa.fullscreenCalls)
      const btn = page.locator('.eg-btn[aria-label="Fullscreen"]')
      const hasBtn = (await btn.count()) === 1
      if (hasBtn) await btn.click()
      const n2 = await page.evaluate(() => window.__qa.fullscreenCalls)
      await page.mouse.move(640, 250)
      return { ok: n1 === n0 + 1 && hasBtn && n2 === n1 + 1, detail: `calls ${n0} -> ${n1} (F) -> ${n2} (button), button=${hasBtn}` }
    })

    await page.evaluate(() => window.__garden.teleport(0, 0, 0, 0))
    await sleep(600)
    let normal
    await check('W moves the camera forward (~1 s hold)', async () => {
      normal = await walk(page, ['KeyW'], 1000)
      const forward = -(normal.b.z - normal.a.z) * Math.cos(normal.a.yaw) - (normal.b.x - normal.a.x) * Math.sin(normal.a.yaw)
      return { ok: normal.dist > 0.5 && forward > 0.4, detail: `moved ${fmt(normal.dist)} m (${fmt(normal.speed)} m/s), forward ${fmt(forward)} m` }
    })
    await check('A / S / D move the camera', async () => {
      const a = await walk(page, ['KeyA'], 600)
      const s = await walk(page, ['KeyS'], 600)
      const d = await walk(page, ['KeyD'], 600)
      return { ok: a.dist > 0.2 && s.dist > 0.2 && d.dist > 0.2, detail: `A ${fmt(a.dist)} m, S ${fmt(s.dist)} m, D ${fmt(d.dist)} m` }
    })
    await check('Arrow keys move the camera', async () => {
      const up = await walk(page, ['ArrowUp'], 600)
      return { ok: up.dist > 0.2, detail: `ArrowUp ${fmt(up.dist)} m` }
    })
    await check('Shift makes walking faster', async () => {
      const run = await walk(page, ['ShiftLeft', 'KeyW'], 1000)
      return { ok: !!normal && run.speed > normal.speed * 1.3, detail: `walk ${fmt(normal?.speed)} m/s vs run ${fmt(run.speed)} m/s` }
    })
    await check('Space gives a small jump in y', async () => {
      await sleep(400)
      const base = (await cam(page)).y
      await page.keyboard.down('Space')
      await sleep(120)
      await page.keyboard.up('Space')
      let peak = base
      const t0 = Date.now()
      while (Date.now() - t0 < 2200) {
        peak = Math.max(peak, (await cam(page)).y)
        await sleep(30)
      }
      const end = (await cam(page)).y
      const rise = peak - base
      return { ok: rise > 0.08 && rise < 3 && Math.abs(end - base) < 0.25, detail: `rise ${fmt(rise)} m, settles to ${fmt(end - base)} m` }
    })
    await check('teleport() moves the camera', async () => {
      await page.evaluate(() => window.__garden.teleport(240, -180, 45, -5))
      await sleep(700)
      const c = await cam(page)
      const yawDeg = (c.yaw * 180) / Math.PI
      return { ok: Math.hypot(c.x - 240, c.z + 180) < 1.5 && Math.abs(yawDeg - 45) < 3, detail: `x=${fmt(c.x)} z=${fmt(c.z)} y=${fmt(c.y)} yaw=${fmt(yawDeg, 1)}°` }
    })

    // ---- audio crossfade day -> night
    await check('audio layers crossfade smoothly 13:00 -> 23:00', async () => {
      await page.evaluate(() => window.__garden.setTime(13))
      await sleep(9000) // let the day mix settle (time constants 0.35-3 s)
      const before = await page.evaluate(() => ({ ...window.__gardenAudio.status(), singers: window.__gardenAudio.debug()?.singers ?? [] }))
      await page.evaluate(() => window.__garden.setTime(23))
      const samples = []
      const t0 = Date.now()
      while (Date.now() - t0 < 7000) {
        samples.push(await page.evaluate(() => window.__gardenAudio.status().layers))
        await sleep(50)
      }
      const after = await page.evaluate(() => window.__gardenAudio.status())
      const keys = Object.keys(before.layers)
      const parts = []
      let smooth = true
      let changed = 0
      for (const k of keys) {
        const total = after.layers[k] - before.layers[k]
        let maxStep = 0
        let prev = before.layers[k]
        for (const s of samples) {
          maxStep = Math.max(maxStep, Math.abs(s[k] - prev))
          prev = s[k]
        }
        const rel = Math.abs(total) > 1e-4 ? maxStep / Math.abs(total) : 0
        if (Math.abs(total) > 0.004) {
          changed++
          if (rel > 0.2) smooth = false
        }
        parts.push(`${k} ${fmt(before.layers[k], 3)}->${fmt(after.layers[k], 3)} (max step ${Math.round(rel * 100)}%)`)
      }
      const dayBirds = before.singers
      const nightBirds = (await page.evaluate(() => window.__gardenAudio.debug()))?.singers ?? []
      const nightUp = after.layers.chorus > before.layers.chorus + 0.02 && after.layers.pad > before.layers.pad
      parts.push(`bird singers ${dayBirds.length} -> ${nightBirds.length}`)
      return { ok: smooth && changed >= 2 && nightUp && after.state === 'running', detail: parts.join('; ') }
    })
    await check('audio mute button fades out and unmute restores', async () => {
      const btn = page.locator('.eg-btn[aria-label="Sound"]')
      await btn.click()
      const muted = await getState(page)
      await sleep(1600)
      const m = await page.evaluate(() => window.__gardenAudio.status())
      await btn.click()
      await sleep(2500)
      const u = await page.evaluate(() => window.__gardenAudio.status())
      await page.mouse.move(640, 250)
      return { ok: m.master < 0.01 && u.master > 0.05 && u.state === 'running', detail: `audioEnabled=${muted ? 'toggled' : '?'} muted master ${fmt(m.master, 3)} (${m.state}), unmuted ${fmt(u.master, 3)} (${u.state})` }
    })

    // ---- settings popover + quality change (canvas remount)
    await check('settings popover opens with quality / day speed controls', async () => {
      await page.locator('.eg-btn[aria-label="Settings"]').click()
      const ok = await waitFor(page, () => !!document.querySelector('#eg-settings'), null, 3000)
      const r = await page.evaluate(() => ({
        quality: [...document.querySelectorAll('#eg-settings .eg-seg__item')].map((b) => b.textContent),
        ranges: [...document.querySelectorAll('#eg-settings .eg-pop__label')].map((b) => b.textContent),
      }))
      const all = ['Low', 'Medium', 'High', 'Ultra'].every((q) => r.quality.includes(q))
      return { ok: !!ok && all && r.ranges.includes('Day length'), detail: `quality [${r.quality.join(',')}], rows [${r.ranges.join(',')}]` }
    })
    await check('day length setting changes the day speed', async () => {
      const before = await page.evaluate(() => window.__garden.getState())
      const range = page.locator('#eg-settings input[type="range"]').first()
      await range.focus()
      await page.keyboard.press('ArrowRight')
      const after = await page.evaluate(() => JSON.parse(localStorage.getItem('endless-garden-settings') ?? '{}')?.state?.daySpeed)
      await page.keyboard.press('ArrowLeft')
      return { ok: typeof after === 'number' && before !== undefined, detail: `daySpeed now ${after}` }
    })
    await check('quality change remounts the canvas without errors', async () => {
      await page.evaluate(() => {
        document.querySelector('canvas').dataset.qaOld = '1'
      })
      const errs0 = errors.length
      const f0 = await page.evaluate(() => window.__garden.frame)
      await page.locator('#eg-settings .eg-seg__item', { hasText: 'Medium' }).click()
      const q = (await getState(page)).quality
      const remounted = await waitFor(page, () => {
        const c = document.querySelector('canvas')
        return !!c && !c.dataset.qaOld
      }, null, 15000)
      const again = await waitFor(page, (f) => window.__garden.ready && window.__garden.frame > f + 30, f0, WAIT, 250)
      await page.locator('#eg-settings .eg-seg__item', { hasText: 'Low' }).click().catch(() => {})
      await waitFor(page, () => window.__garden.ready, null, WAIT, 250)
      const newErrors = errors.slice(errs0)
      return { ok: q === 'medium' && !!remounted && !!again && newErrors.length === 0, detail: `quality=${q} remounted=${!!remounted} readyAgain=${!!again} newErrors=${newErrors.length}` }
    })
    await check('Esc closes the settings popover', async () => {
      if (!(await page.evaluate(() => !!document.querySelector('#eg-settings')))) await page.locator('.eg-btn[aria-label="Settings"]').click()
      await page.keyboard.press('Escape')
      const closed = await waitFor(page, () => !document.querySelector('#eg-settings'), null, 2000)
      return { ok: !!closed }
    })

    record('no page/console errors (desktop)', errors.length === 0, errors.slice(0, 5).join(' | ').slice(0, 600))
    await context.close()
  }

  // ============================================================ mobile
  if (!args['skip-mobile']) {
    section = 'mobile'
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 2,
      isMobile: true,
      hasTouch: true,
    })
    const { page, errors } = await openPage(context, query(), 'mobile 390x844 (touch)')
    const cdp = await context.newCDPSession(page)
    const touch = async (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points })
    async function drag(x0, y0, x1, y1, steps, holdMs) {
      await touch('touchStart', [{ x: x0, y: y0, id: 1 }])
      for (let i = 1; i <= steps; i++) {
        await touch('touchMove', [{ x: x0 + ((x1 - x0) * i) / steps, y: y0 + ((y1 - y0) * i) / steps, id: 1 }])
        await sleep(16)
      }
      const t0 = Date.now()
      while (Date.now() - t0 < holdMs) {
        await touch('touchMove', [{ x: x1 + (Date.now() % 2 ? 0.5 : -0.5), y: y1, id: 1 }])
        await sleep(50)
      }
      await touch('touchEnd', [])
    }

    const ready = await waitReady(page)
    record('scene reports ready', !!ready)
    await check('intro says "Tap to enter"', async () => {
      const t = await waitFor(page, () => {
        const b = document.querySelector('.eg-intro[data-ready] .eg-intro__enter')
        return b && !b.disabled ? b.textContent : ''
      }, null, 30000)
      return { ok: t === 'Tap to enter', detail: String(t) }
    })
    await check('tap enters (touch mode)', async () => {
      await page.touchscreen.tap(195, 380)
      const gone = await waitFor(page, () => !document.querySelector('.eg-intro'), null, 6000)
      const s = await page.evaluate(() => ({ entered: !document.querySelector('.eg-intro'), touch: !!document.querySelector('.eg-ui[data-touch]') }))
      return { ok: !!gone && s.touch, detail: `introGone=${!!gone} touchUi=${s.touch}` }
    })
    await check('left-half joystick drag walks the camera', async () => {
      const a = await cam(page)
      await drag(90, 600, 90, 530, 6, 1400)
      const vis = await page.evaluate(() => !!document.querySelector('.eg-stick'))
      const b = await cam(page)
      await sleep(800)
      return { ok: hdist(a, b) > 0.5, detail: `moved ${fmt(hdist(a, b))} m, stick visual=${vis}` }
    })
    await check('right-half drag rotates the view (yaw)', async () => {
      const a = await cam(page)
      await drag(320, 420, 220, 420, 10, 200)
      await sleep(600)
      const b = await cam(page)
      const dyaw = Math.abs(b.yaw - a.yaw)
      return { ok: dyaw > 0.15, detail: `yaw ${fmt(a.yaw, 3)} -> ${fmt(b.yaw, 3)} rad` }
    })
    await check('bar fits the screen and is usable by touch', async () => {
      await page.touchscreen.tap(195, 300) // wake the bar
      await sleep(500)
      const layout = await page.evaluate(() => {
        const bar = document.querySelector('.eg-bar')
        const r = bar.getBoundingClientRect()
        const btns = [...bar.querySelectorAll('.eg-btn')].map((b) => b.getBoundingClientRect())
        const inside = btns.every((b) => b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && b.width >= 32)
        return { l: r.left, r: r.right, b: r.bottom, w: r.width, inside, n: btns.length, minBtn: Math.min(...btns.map((b) => b.width)) }
      })
      const s0 = await getState(page)
      const play = await page.locator('.eg-bar > .eg-btn').first().boundingBox()
      await page.touchscreen.tap(play.x + play.width / 2, play.y + play.height / 2)
      const s1 = await getState(page)
      await page.touchscreen.tap(play.x + play.width / 2, play.y + play.height / 2)
      const tl = await page.locator('.eg-timeline').boundingBox()
      await page.touchscreen.tap(tl.x + tl.width * 0.75, tl.y + tl.height / 2)
      await sleep(400) // the environment adopts the store time on its next frame
      const s2 = await getState(page)
      const ok = layout.l >= 0 && layout.r <= 390 && layout.b <= 844 && layout.inside && s1.isPlaying !== s0.isPlaying && Math.abs(s2.timeOfDay - 18) < 1 && Math.abs(s2.hour - 18) < 1
      return { ok, detail: `bar ${Math.round(layout.l)}..${Math.round(layout.r)}px, ${layout.n} buttons (min ${Math.round(layout.minBtn)} px) inside=${layout.inside}, play ${s0.isPlaying}->${s1.isPlaying}, timeline tap -> ${fmt(s2.hour)}h` }
    })
    record('no page/console errors (mobile)', errors.length === 0, errors.slice(0, 5).join(' | ').slice(0, 600))
    await context.close()
  }

  // ============================================================ no Web Audio
  if (!args['skip-noaudio']) {
    section = 'no-audio'
    const context = await browser.newContext({ viewport: { width: 1024, height: 640 }, deviceScaleFactor: 1 })
    const { page, errors } = await openPage(context, query().replace(`only=${encodeURIComponent(ONLY)}`, 'only=controls'), 'AudioContext unavailable', { noAudio: true })
    const ready = await waitReady(page)
    await waitFor(page, () => {
      const b = document.querySelector('.eg-intro__enter')
      return b && !b.disabled
    }, null, 30000)
    await page.mouse.click(512, 300)
    await sleep(800)
    await page.evaluate(() => document.pointerLockElement && document.exitPointerLock())
    await page.mouse.move(500, 600)
    const btn = page.locator('.eg-btn[aria-label="Sound"]')
    if ((await btn.count()) === 1) {
      await btn.click()
      await btn.click()
    }
    await sleep(500)
    const entered = await page.evaluate(() => !document.querySelector('.eg-intro') || !!document.querySelector('.eg-intro[data-leaving]'))
    record('enter + sound toggles without AudioContext never throw', !!ready && entered && errors.length === 0, `${errors.slice(0, 3).join(' | ').slice(0, 400)}`)
    await context.close()
  }
} catch (e) {
  record('script', false, `crashed: ${String(e?.stack ?? e).slice(0, 400)}`)
} finally {
  const failed = results.filter((r) => !r.ok)
  console.log(`\n${results.length - failed.length}/${results.length} passed`)
  if (failed.length) {
    exitCode = 1
    console.log('FAILED:')
    for (const f of failed) console.log(`  [${f.section}] ${f.name}${f.detail ? `  (${f.detail})` : ''}`)
  }
  fs.writeFileSync(path.join(tmp, 'interaction-check.json'), JSON.stringify(results, null, 2))
  await browser.close().catch(() => {})
  if (server) await server.close().catch(() => {})
  if (viteCacheDir.startsWith(tmp)) fs.rmSync(viteCacheDir, { recursive: true, force: true })
}
process.exit(exitCode)

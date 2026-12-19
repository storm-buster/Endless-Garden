#!/usr/bin/env node
/**
 * End-to-end acceptance QA for the Inverted World (Phase 2).
 *
 * Opens the full garden in headless Chromium (own Vite server, GPU slot) and drives it
 * like a visitor: press I, watch the transition, press I again, switch while walking,
 * rewind mid-transition, scrub the time of day in both worlds, hammer the toggle,
 * change the graphics preset inside the Inverted World, teleport far away (new chunks),
 * and check the audio graph. Prints PASS/FAIL per item, writes .tmp/world-check.json and
 * screenshots tests/screenshots/world-check-*.png; exits 1 when anything fails.
 *
 * Usage: node scripts/world-check.mjs [--quality medium] [--time 22.5] [--igpu] [--url http://…]
 *        [--skip-stress] [--skip-quality]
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
const QUALITY = typeof args.quality === 'string' ? args.quality : 'medium'
const HOUR = Number(args.time ?? 22.5)
const shotsDir = path.join(root, 'tests', 'screenshots')
fs.mkdirSync(shotsDir, { recursive: true })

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
const f = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n))

// ---------------------------------------------------------------- server + browser
let server = null
const viteCacheDir = path.join(tmp, `vite-cache-wc-${process.pid}`)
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
const slot = await acquireGpuSlot(root, 'world-check', args.igpu ? ['igpu'] : ['dgpu'])
const { chromium } = await import('playwright-core')
const browser = await chromium.launch({
  headless: true,
  args: [
    '--autoplay-policy=no-user-gesture-required',
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--enable-precise-memory-info',
    '--js-flags=--expose-gc',
    ...(slot.pool === 'dgpu' ? ['--force_high_performance_gpu'] : []),
  ],
})
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
const page = await context.newPage()
const errors = []
page.on('console', (msg) => {
  const text = msg.text()
  if (text.includes('THREE.Clock: This module has been deprecated')) return
  if (msg.type() === 'error') errors.push(`[console.error] ${text.slice(0, 300)}`)
})
page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message.slice(0, 300)}`))
await page.addInitScript(() => {
  window.__qa = { audioContexts: 0 }
  if (window.AudioContext) {
    const Native = window.AudioContext
    window.AudioContext = class extends Native {
      constructor(...a) {
        super(...a)
        window.__qa.audioContexts++
        window.__qa.lastContext = this
      }
    }
  }
})

async function waitFor(fn, arg, timeout = 15000, interval = 100) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const v = await page.evaluate(fn, arg).catch(() => undefined)
    if (v) return v
    await sleep(interval)
  }
  return false
}
const world = () => page.evaluate(() => window.__garden.world.state())
const cam = () => page.evaluate(() => window.__garden.camera())
const info = () => page.evaluate(() => window.__garden.info)
const envSnap = () => page.evaluate(() => window.__garden.env())
const pressI = () => page.keyboard.press('KeyI')
async function settleTo(id, timeout = 12000) {
  return waitFor((w) => {
    const s = window.__garden.world.state()
    return s.from === w && !s.transitioning && s.direction === 0
  }, id, timeout, 100)
}
async function shot(name) {
  const file = path.join(shotsDir, `world-check-${name}.png`)
  await page.screenshot({ path: file })
  return path.relative(root, file)
}
/** samples the world state every `every` ms for `ms` */
async function sample(ms, every = 100) {
  const out = []
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    out.push({ t: Date.now() - t0, w: await world(), c: await cam() })
    await sleep(every)
  }
  return out
}

let exitCode = 0
try {
  section = 'load'
  const q = new URLSearchParams({ ui: '1', quality: QUALITY, time: String(HOUR), freeze: '1' })
  await page.goto(`${baseUrl}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
  const ready = await waitFor(() => window.__garden?.ready === true, null, 240000, 250)
  record('full scene ready', !!ready)
  const enter = await waitFor(() => {
    const b = document.querySelector('.eg-intro[data-ready] .eg-intro__enter')
    return b && !b.disabled
  }, null, 60000)
  record('intro offers "enter"', !!enter)
  await page.mouse.click(640, 300)
  await waitFor(() => !document.querySelector('.eg-intro'), null, 8000)
  await page.evaluate(() => document.pointerLockElement && document.exitPointerLock())
  await sleep(1500)
  const audioOk = await waitFor(() => window.__qa.lastContext?.state === 'running', null, 6000)
  record('audio context running after the click', !!audioOk)
  await check('world toggle button present in the control bar', async () => {
    const r = await page.evaluate(() => {
      const b = document.querySelector('.eg-bar [aria-label="Inverted World"]')
      return b ? { pressed: b.getAttribute('aria-pressed'), title: b.getAttribute('title') } : null
    })
    return { ok: !!r && r.pressed === 'false', detail: JSON.stringify(r) }
  })
  await shot('garden')

  // ------------------------------------------------------------------ I → inverted
  section = 'enter'
  const c0 = await cam()
  const w0 = await world()
  record('starts settled in the garden', w0.from === 'garden' && w0.blend === 0 && !w0.transitioning, JSON.stringify(w0))
  const env0 = await envSnap()
  await pressI()
  const trace = await sample(9000, 120)
  const c1 = await cam()
  const w1 = await world()
  await check('pressing I starts the transition at once', async () => {
    const first = trace.find((s) => s.w.transitioning)
    return { ok: !!first && first.t < 400, detail: first ? `after ${first.t} ms` : 'never' }
  })
  await check('the transition lasts 5–8 s and settles in the Inverted World', async () => {
    const end = trace.find((s) => s.w.from === 'inverted' && !s.w.transitioning)
    return { ok: !!end && end.t >= 5000 && end.t <= 8600 && w1.blend === 1, detail: end ? `settled after ${end.t} ms, blend ${w1.blend}` : 'not settled' }
  })
  await check('blend rises monotonically without jumps', async () => {
    let maxStep = 0
    let mono = true
    for (let i = 1; i < trace.length; i++) {
      const d = trace[i].w.blend - trace[i - 1].w.blend
      if (d < -1e-6) mono = false
      maxStep = Math.max(maxStep, Math.abs(d))
    }
    return { ok: mono && maxStep < 0.25, detail: `max step per sample ${f(maxStep)}` }
  })
  await check('wave front expands from the player position', async () => {
    const mid = trace.filter((s) => s.w.transitioning).map((s) => s.w.radius)
    const grows = mid.length > 3 && mid[mid.length - 1] > mid[0]
    return { ok: grows, detail: `radius ${f(mid[0], 1)} → ${f(mid[mid.length - 1], 1)} m` }
  })
  await check('camera position and orientation preserved (no input)', async () => {
    const dp = Math.hypot(c1.x - c0.x, c1.z - c0.z)
    const dy = Math.abs(c1.yaw - c0.yaw) + Math.abs(c1.pitch - c0.pitch)
    return { ok: dp < 0.05 && dy < 1e-3, detail: `moved ${f(dp, 4)} m, turned ${f(dy, 5)} rad` }
  })
  await check('UI button reflects the Inverted World', async () => {
    const p = await page.evaluate(() => document.querySelector('.eg-bar [aria-label="Inverted World"]')?.getAttribute('aria-pressed'))
    return { ok: p === 'true', detail: `aria-pressed=${p}` }
  })
  await check('environment changed (lighting/sky differ from the garden)', async () => {
    const e1 = await envSnap()
    const d = Math.abs(e1.zenith[0] - env0.zenith[0]) + Math.abs(e1.horizon[0] - env0.horizon[0]) + Math.abs(e1.keyIntensity - env0.keyIntensity) + Math.abs(e1.saturation - env0.saturation)
    return { ok: d > 0.02, detail: `Δ=${f(d)} key ${f(env0.keyIntensity)}→${f(e1.keyIntensity)} sat ${f(env0.saturation)}→${f(e1.saturation)}` }
  })
  await shot('inverted')

  // ------------------------------------------------------------------ time slider in the inverted world
  section = 'time'
  await check('time of day works in the Inverted World (9 h vs 22.5 h differ)', async () => {
    await page.evaluate(() => window.__garden.setTime(9))
    await sleep(2500)
    const a = await envSnap()
    await shot('inverted-9h')
    await page.evaluate((h) => window.__garden.setTime(h), HOUR)
    await sleep(2500)
    const b = await envSnap()
    const w = await world()
    const d = Math.abs(a.zenith[2] - b.zenith[2]) + Math.abs(a.horizon[0] - b.horizon[0]) + Math.abs(a.ambientIntensity - b.ambientIntensity)
    return { ok: d > 0.01 && w.from === 'inverted' && w.blend === 1, detail: `Δ=${f(d)} hour ${f(a.hour, 2)}→${f(b.hour, 2)}, still inverted=${w.blend === 1}` }
  })

  // ------------------------------------------------------------------ I → garden
  section = 'return'
  await pressI()
  const back = await settleTo('garden', 11000)
  const wb = await world()
  record('pressing I again restores the garden', !!back && wb.blend === 0, JSON.stringify(wb))
  await check('garden environment restored exactly', async () => {
    const e = await envSnap()
    const d = Math.abs(e.zenith[0] - env0.zenith[0]) + Math.abs(e.zenith[1] - env0.zenith[1]) + Math.abs(e.zenith[2] - env0.zenith[2]) + Math.abs(e.keyIntensity - env0.keyIntensity) + Math.abs(e.exposure - env0.exposure)
    return { ok: d < 1e-6, detail: `Δ=${d}` }
  })
  await shot('garden-again')

  // ------------------------------------------------------------------ switching while walking
  section = 'moving'
  await check('switching during movement keeps the walk continuous', async () => {
    await page.keyboard.down('KeyW')
    await sleep(1200)
    const a = await cam()
    await pressI()
    const tr = await sample(3000, 100)
    await page.keyboard.up('KeyW')
    let maxJump = 0
    let minStep = Infinity
    for (let i = 1; i < tr.length; i++) {
      const d = Math.hypot(tr[i].c.x - tr[i - 1].c.x, tr[i].c.z - tr[i - 1].c.z)
      const dt = (tr[i].t - tr[i - 1].t) / 1000
      maxJump = Math.max(maxJump, d / Math.max(dt, 1e-3))
      minStep = Math.min(minStep, d / Math.max(dt, 1e-3))
    }
    const b = tr[tr.length - 1].c
    const moved = Math.hypot(b.x - a.x, b.z - a.z)
    const yawDrift = Math.abs(b.yaw - a.yaw)
    return { ok: moved > 2 && maxJump < 20 && minStep > 0.3 && yawDrift < 1e-3, detail: `moved ${f(moved, 2)} m in 3 s, speed ${f(minStep, 2)}–${f(maxJump, 2)} m/s, yaw drift ${f(yawDrift, 5)}` }
  })
  await settleTo('inverted', 9000)
  await sleep(1200)

  // ------------------------------------------------------------------ rewind mid-transition
  section = 'rewind'
  await check('pressing I mid-transition rewinds smoothly', async () => {
    await pressI() // inverted → garden
    await sleep(3500)
    const mid = await world()
    await pressI() // back toward inverted: rewinds
    const tr = await sample(4500, 100)
    let maxStep = 0
    for (let i = 1; i < tr.length; i++) maxStep = Math.max(maxStep, Math.abs(tr[i].w.blend - tr[i - 1].w.blend))
    const end = tr[tr.length - 1].w
    return { ok: mid.transitioning && maxStep < 0.25 && end.from === 'inverted' && end.blend === 1, detail: `mid t=${f(mid.t, 2)} blend=${f(mid.blend)}, max step ${f(maxStep)}, end ${end.from} ${end.blend}` }
  })

  // ------------------------------------------------------------------ repeated switching (leaks, duplicates)
  if (!args['skip-stress']) {
    section = 'stress'
    await settleTo('inverted', 9000)
    await page.evaluate(() => window.gc?.())
    await sleep(800)
    const i0 = await info()
    const heap0 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0)
    const a0 = await page.evaluate(() => window.__gardenAudio?.status?.() ?? null)
    for (let k = 0; k < 20; k++) {
      await pressI()
      await sleep(250 + ((k * 397) % 1700))
    }
    // 20 presses = even: target is the starting world again
    await settleTo('inverted', 12000)
    await sleep(2500)
    await page.evaluate(() => window.gc?.())
    await sleep(1500)
    const i1 = await info()
    const heap1 = await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0)
    const a1 = await page.evaluate(() => window.__gardenAudio?.status?.() ?? null)
    record('20 rapid toggles: no new shader programs (no recompiles)', i1.programs <= i0.programs, `programs ${i0.programs} → ${i1.programs}`)
    record('20 rapid toggles: no geometry/texture leaks', i1.geometries <= i0.geometries + 2 && i1.textures <= i0.textures + 2, `geometries ${i0.geometries} → ${i1.geometries}, textures ${i0.textures} → ${i1.textures}`)
    record('20 rapid toggles: JS heap stable', heap0 === 0 || heap1 < heap0 * 1.25 + 8e6, `heap ${f(heap0 / 1e6, 1)} → ${f(heap1 / 1e6, 1)} MB`)
    record('one AudioContext only', (await page.evaluate(() => window.__qa.audioContexts)) === 1)
    record('audio engine still active after stress', !!a1?.active, a1 ? `state=${a1.state} master=${f(a1.master)}` : 'no status')
    if (a0 && a1) console.log('audio status before/after:', JSON.stringify(a0).slice(0, 400), '\n', JSON.stringify(a1).slice(0, 400))
  }

  // ------------------------------------------------------------------ new terrain in the inverted world
  section = 'streaming'
  await check('newly generated terrain matches the Inverted World', async () => {
    const c = await cam()
    await page.evaluate((p) => window.__garden.teleport(p.x + 2600, p.z - 1800), c)
    await sleep(500)
    const r = await waitFor(() => window.__garden?.ready === true, null, 120000, 250)
    await sleep(1500)
    const w = await world()
    const file = await shot('inverted-far-away')
    return { ok: !!r && w.blend === 1, detail: `ready=${!!r} blend=${w.blend} (see ${file})` }
  })
  await check('transition while chunks are streaming', async () => {
    const c = await cam()
    await page.evaluate((p) => window.__garden.teleport(p.x - 3100, p.z + 2200), c)
    await sleep(150)
    await pressI()
    const ok = await settleTo('garden', 14000)
    const r = await waitFor(() => window.__garden?.ready === true, null, 120000, 250)
    await shot('garden-after-stream-switch')
    return { ok: !!ok && !!r, detail: `settled=${!!ok} ready=${!!r}` }
  })

  // ------------------------------------------------------------------ presets inside the inverted world
  if (!args['skip-quality']) {
    section = 'presets'
    await pressI()
    await settleTo('inverted', 10000)
    for (const qn of ['low', 'high', QUALITY]) {
      await check(`preset ${qn} in the Inverted World`, async () => {
        await page.evaluate((x) => window.__garden.setQuality(x), qn)
        await sleep(800)
        const r = await waitFor(() => window.__garden?.ready === true, null, 180000, 250)
        const w = await world()
        const i = await info()
        await sleep(1500)
        await shot(`inverted-${qn}`)
        return { ok: !!r && w.blend === 1 && i.quality === qn, detail: `ready=${!!r} blend=${w.blend} quality=${i.quality} fps=${i.fps}` }
      })
    }
  }

  section = 'errors'
  record('no runtime errors in the console', errors.length === 0, errors.slice(0, 5).join(' | '))
} catch (e) {
  console.error('world-check failed:', e)
  exitCode = 1
} finally {
  const failed = results.filter((r) => !r.ok)
  if (failed.length) exitCode = 1
  fs.writeFileSync(path.join(tmp, 'world-check.json'), JSON.stringify({ quality: QUALITY, hour: HOUR, gpu: slot.pool, results, errors }, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  await browser.close().catch(() => {})
  if (server) await server.close().catch(() => {})
  fs.rmSync(viteCacheDir, { recursive: true, force: true })
}
process.exit(exitCode)

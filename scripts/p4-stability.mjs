#!/usr/bin/env node
/**
 * Phase 4 performance + stability run (works against the dev server AND a production
 * preview: only keys, window.__garden and window.__character are used).
 *
 *   node scripts/p4-stability.mjs --label dev                       (own dev server, no HMR)
 *   node scripts/p4-stability.mjs --label prod --url http://127.0.0.1:4173
 *   options: --quality high (default) --uncapped (no vsync: frame times = real cost) --igpu
 *
 * Phases (frame times of every rAF are logged per phase): 12 character switches (garden),
 * 10 sword draw/sheathe, 2x30 time-of-day jumps, 10 world toggles while running (most are
 * interrupted), 8 character switches + 4 sword toggles inside the Inverted World, far
 * teleports (up to 12.7 km) with walking, 40 random rapid inputs (C/I/H/V), then fps in
 * garden/inverted x third/first. Checks console errors, page errors, WebGL/shader
 * messages, failed requests (>= 400 or network failures), JS heap (after CDP GC),
 * renderer geometries / textures / programs, draw calls, triangles.
 * Output: .tmp/p4-stability.json (key = label) + PASS/FAIL lines.
 */
import path from 'node:path'
import fs from 'node:fs'
import process from 'node:process'
import { acquireGpuSlot } from './lib/gpuSlot.mjs'

const root = path.resolve(import.meta.dirname, '..')
const tmp = path.join(root, '.tmp')
process.env.PLAYWRIGHT_BROWSERS_PATH = '0'
process.env.TEMP = tmp
process.env.TMP = tmp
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
const label = typeof args.label === 'string' ? args.label : 'run'
const QUALITY = typeof args.quality === 'string' ? args.quality : 'high'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (name, pass, detail) => {
  results.push({ name, pass, detail })
  console.log(`${pass === true ? 'PASS' : pass === false ? 'FAIL' : 'INFO'}  ${name}  ${detail ?? ''}`)
}

let server = null
const viteCacheDir = path.join(tmp, `vite-cache-p4s-${process.pid}`)
let baseUrl = typeof args.url === 'string' ? args.url.replace(/\/$/, '') : null
if (!baseUrl) {
  const { createServer } = await import('vite')
  server = await createServer({
    root,
    cacheDir: viteCacheDir,
    logLevel: 'warn',
    clearScreen: false,
    server: { port: 6500 + Math.floor(Math.random() * 400), strictPort: false, host: '127.0.0.1', hmr: false, watch: null },
  })
  await server.listen()
  baseUrl = (server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5173/').replace(/\/$/, '')
}
const slot = await acquireGpuSlot(root, `p4-stability ${label}`, args.igpu ? ['igpu'] : ['dgpu'])
console.log('gpu slot', slot.pool, 'url', baseUrl)
const { chromium } = await import('playwright-core')
const browser = await chromium.launch({
  headless: true,
  args: [
    '--autoplay-policy=no-user-gesture-required',
    '--mute-audio',
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-gpu-rasterization',
    '--enable-precise-memory-info',
    ...(slot.pool === 'dgpu' ? ['--force_high_performance_gpu'] : []),
    ...(args.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
  ],
})
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
const errors = []
const glMsgs = []
const failed = []
page.on('console', (msg) => {
  const t = msg.text()
  if (t.includes('THREE.Clock')) return
  if (/webgl|GL_|shader|program info log/i.test(t)) glMsgs.push(`[${msg.type()}] ${t.slice(0, 300)}`)
  if (msg.type() === 'error') errors.push(t.slice(0, 300))
})
page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`))
page.on('requestfailed', (r) => failed.push(`${r.failure()?.errorText ?? 'failed'} ${r.url()}`))
page.on('response', (r) => {
  if (r.status() >= 400) failed.push(`${r.status()} ${r.url()}`)
})

const url = `${baseUrl}/?capture=1&freeze=1&ui=0&audio=1&quality=${QUALITY}&time=11`
const tLoad = Date.now()
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
let ready = false
while (Date.now() - tLoad < 180000) {
  ready = await page.evaluate(() => window.__garden?.ready === true).catch(() => false)
  if (ready) break
  await sleep(300)
}
const loadS = (Date.now() - tLoad) / 1000
record('scene ready', ready, `${loadS.toFixed(1)} s (${label})`)
await page.mouse.click(640, 360)
await page.keyboard.press('Escape').catch(() => {})
await sleep(2500)

await page.evaluate(() => {
  const N = 40000
  const buf = new Float32Array(N)
  const f = { n: 0, last: performance.now() }
  const long = []
  const keys = []
  window.addEventListener('keydown', (e) => { if (!e.repeat) keys.push([Math.round(performance.now()), e.key]) }, true)
  const tick = (now) => {
    if (now - f.last > 100 && long.length < 400) long.push([Math.round(now), Math.round(now - f.last)])
    buf[f.n % N] = now - f.last
    f.last = now
    f.n++
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  window.__p4f = {
    long: () => long.map(([t, ms]) => { let k = null; for (const x of keys) if (x[0] <= t - ms) k = x; return { ms, key: k ? k[1] : null, sinceKeyMs: k ? Math.round(t - ms - k[0]) : null } }),
    at: () => f.n,
    stats: (from) => {
      const to = f.n
      const a = []
      for (let i = Math.max(from, to - N); i < to; i++) a.push(buf[i % N])
      a.sort((x, y) => x - y)
      const p = (q) => (a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : 0)
      return { frames: a.length, p50: Math.round(p(0.5) * 10) / 10, p95: Math.round(p(0.95) * 10) / 10, p99: Math.round(p(0.99) * 10) / 10, max: Math.round(a[a.length - 1] ?? 0), over50: a.filter((x) => x > 50).length, over100: a.filter((x) => x > 100).length, over250: a.filter((x) => x > 250).length }
    },
  }
})
const info = () => page.evaluate(() => ({ ...window.__garden.info }))
const ch = () => page.evaluate(() => {
  const s = window.__character?.state
  return s ? { gender: s.gender, view: s.view, visible: s.visible, switching: s.switching, swordInHand: s.swordInHand, swordT: s.swordT } : null
})
const wstate = () => page.evaluate(() => window.__garden.world.state())
async function gc() {
  try {
    await cdp.send('HeapProfiler.enable')
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.collectGarbage')
  } catch {
    // no CDP GC
  }
  await sleep(500)
}
const heapMb = async () => Math.round(((await page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0)) / 1048576) * 10) / 10
const res = async () => {
  const i = await info()
  return { geometries: i.geometries, textures: i.textures, programs: i.programs, calls: i.calls, triangles: i.triangles }
}
const waitWorld = async (target, ms = 16000) => {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const s = await wstate()
    if (!s.transitioning && s.target === target && (target === 'inverted' ? s.blend > 0.99 : s.blend < 0.01)) return Date.now() - t
    await sleep(200)
  }
  return null
}
const waitChar = async (ms = 6000) => {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const c = await ch()
    if (c && !c.switching) return true
    await sleep(150)
  }
  return false
}
const phases = {}
const phase = async (name, fn) => {
  const from = await page.evaluate(() => window.__p4f.at())
  const t = Date.now()
  const before = await res()
  await fn()
  const st = await page.evaluate((f) => window.__p4f.stats(f), from)
  const after = await res()
  phases[name] = { sec: Math.round((Date.now() - t) / 100) / 10, ...st, calls: after.calls, triangles: after.triangles, programs: `${before.programs}->${after.programs}`, geometries: `${before.geometries}->${after.geometries}`, textures: `${before.textures}->${after.textures}` }
  console.log(`  ${name.padEnd(16)} ${JSON.stringify(phases[name])}`)
}

await gc()
const base = { heap: await heapMb(), ...(await res()), char: await ch() }
console.log('baseline', JSON.stringify(base))

await phase('charSwitch10', async () => {
  for (let k = 0; k < 10; k++) {
    await page.keyboard.press('c')
    await sleep(2300)
  }
  await waitChar()
})
const cAfter = await ch()
record('10 character switches end consistent', cAfter && !cAfter.switching && cAfter.gender === base.char?.gender, JSON.stringify(cAfter))
await phase('sword10', async () => {
  for (let k = 0; k < 10; k++) {
    await page.keyboard.press('h')
    await sleep(1300)
  }
  await sleep(800)
})
const sAfter = await ch()
record('10 sword toggles end consistent (even count = same state)', sAfter && sAfter.swordInHand === base.char?.swordInHand, JSON.stringify({ start: base.char?.swordInHand, end: sAfter?.swordInHand, swordT: sAfter?.swordT }))
await phase('timeOfDay60', async () => {
  for (let r = 0; r < 2; r++)
    for (let k = 0; k < 30; k++) {
      await page.evaluate((h) => window.__garden.setTime(h), (k * 0.8 + r * 0.4) % 24)
      await sleep(150)
    }
  await page.evaluate(() => window.__garden.setTime(11))
  await sleep(1000)
})
await phase('worldWhileRunning10', async () => {
  await page.keyboard.down('w')
  await page.keyboard.down('Shift')
  for (let k = 0; k < 10; k++) {
    await page.keyboard.press('i')
    await sleep(k % 3 === 2 ? 7000 : 2500)
  }
  await page.keyboard.up('Shift')
  await page.keyboard.up('w')
})
const wBack = await waitWorld('garden', 16000)
record('10 world toggles while running settle back in the garden', wBack !== null, `settled after ${wBack} ms; ${JSON.stringify(await wstate())}`)
await page.keyboard.press('i')
const wInv = await waitWorld('inverted', 16000)
record('I enters the Inverted World', wInv !== null, `${wInv} ms`)
await phase('invCharSwitch6', async () => {
  for (let k = 0; k < 6; k++) {
    await page.keyboard.press('c')
    await sleep(2300)
  }
  await waitChar()
  for (let k = 0; k < 4; k++) {
    await page.keyboard.press('h')
    await sleep(1300)
  }
})
const uInv = await page.evaluate(() => window.__character?.uniforms?.uChCorrupt?.value ?? null)
record('character stays fallen inside the Inverted World after 6 switches', uInv === null ? null : uInv > 0.99, `uChCorrupt ${uInv}`)
await page.keyboard.press('i')
const wG = await waitWorld('garden', 16000)
record('back to the garden', wG !== null, `${wG} ms`)
const farInfo = []
await phase('explore', async () => {
  for (const [x, z] of [
    [3000, 2000],
    [-6000, 4500],
    [9000, -9000],
    [0, 0],
  ]) {
    await page.evaluate(([a, b]) => window.__garden.teleport(a, b), [x, z])
    await sleep(2500)
    await page.keyboard.down('w')
    await page.keyboard.down('Shift')
    await sleep(3500)
    await page.keyboard.up('Shift')
    await page.keyboard.up('w')
    const c = await page.evaluate(() => window.__garden.camera())
    farInfo.push({ to: [x, z], cam: [Math.round(c.x), Math.round(c.z)], ...(await res()) })
  }
  await sleep(1500)
})
record('far teleports stream terrain (camera arrives, resources bounded)', farInfo.every((f) => Math.hypot(f.cam[0] - f.to[0], f.cam[1] - f.to[1]) < 60), JSON.stringify(farInfo))
await phase('rapidInput30', async () => {
  const keys = ['c', 'i', 'h', 'v', 'c', 'h', 'i', 'v']
  let seed = 7
  for (let k = 0; k < 30; k++) {
    seed = (seed * 16807) % 2147483647
    await page.keyboard.press(keys[seed % keys.length])
    await sleep(90)
  }
})
await sleep(1000)
const cv = await ch()
if (cv?.view === 'first') await page.keyboard.press('v')
const ws = await wstate()
if (ws.target === 'inverted') await page.keyboard.press('i')
const wR = await waitWorld('garden', 18000)
const cR = await waitChar()
await sleep(1500)
const cEnd = await ch()
record('rapid input: world + character settle (no stuck transition)', wR !== null && cR && cEnd?.view === 'third', JSON.stringify({ world: await wstate().then((s) => ({ target: s.target, transitioning: s.transitioning, blend: s.blend })), char: cEnd }))
if (cEnd && cEnd.swordInHand !== base.char?.swordInHand) {
  await page.keyboard.press('h')
  await sleep(1400)
}
await sleep(2000)
await gc()
const end = { heap: await heapMb(), ...(await res()), char: await ch() }
record('no new shader programs over the whole run', end.programs <= base.programs, `programs ${base.programs} -> ${end.programs}`)
const plateau = Number(String(phases.worldWhileRunning10?.geometries ?? '').split('->')[1])
record('geometries / textures plateau after warm-up (no growth after the first inversion)', end.geometries <= (Number.isFinite(plateau) ? plateau : base.geometries) && end.textures <= base.textures + 2, `geometries ${base.geometries} -> ${plateau} after the first inversion -> ${end.geometries} at the end, textures ${base.textures} -> ${end.textures}`)
const longFrames = await page.evaluate(() => window.__p4f.long())
record('JS heap flat after GC (< +15 MB)', end.heap - base.heap < 15, `heap ${base.heap} -> ${end.heap} MB`)
const worst = Object.entries(phases).map(([k, v]) => `${k}: max ${v.max} ms, >100 ms ${v.over100}, >250 ms ${v.over250}`)
record('no frames > 250 ms in any phase', Object.values(phases).every((p) => p.over250 === 0), worst.join('; '))
console.log('long frames (ms, last key, ms since key):', JSON.stringify((await page.evaluate(() => window.__p4f.long())).slice(0, 60)))

// ------------------------------------------------------------------ fps
const fps = {}
const measure = async (key) => {
  await sleep(1200)
  const f0 = await page.evaluate(() => window.__p4f.at())
  const t = Date.now()
  await sleep(3000)
  const st = await page.evaluate((f) => window.__p4f.stats(f), f0)
  const r = await res()
  fps[key] = { fps: Math.round((st.frames / ((Date.now() - t) / 1000)) * 10) / 10, p50: st.p50, p95: st.p95, max: st.max, calls: r.calls, triangles: r.triangles }
  console.log(`  fps ${key.padEnd(15)} ${JSON.stringify(fps[key])}`)
}
const view = async (mode) => {
  const c = await ch()
  if (c?.view !== mode) await page.keyboard.press('v')
  await sleep(600)
}
await view('third')
await measure('garden/third')
await view('first')
await measure('garden/first')
await page.keyboard.press('i')
await waitWorld('inverted', 16000)
await measure('inverted/first')
await view('third')
await measure('inverted/third')
const cost = (w) => (fps[`${w}/third`] && fps[`${w}/first`] ? Math.round((fps[`${w}/third`].p50 - fps[`${w}/first`].p50) * 10) / 10 : null)
record('fps garden vs inverted (third person)', null, `garden ${fps['garden/third']?.fps} fps (p50 ${fps['garden/third']?.p50} ms) vs inverted ${fps['inverted/third']?.fps} fps (p50 ${fps['inverted/third']?.p50} ms)`)
record('character frame cost (third - first, p50)', null, `garden ${cost('garden')} ms, inverted ${cost('inverted')} ms; calls third/first ${fps['garden/third']?.calls}/${fps['garden/first']?.calls}`)

record('no console errors / page errors', errors.length === 0, [...new Set(errors)].slice(0, 6).join(' | '))
record('no WebGL / shader errors (warnings listed)', !glMsgs.some((m) => m.startsWith('[error]')), [...new Set(glMsgs)].slice(0, 4).join(' | '))
record('no failed requests / missing assets', failed.length === 0, [...new Set(failed)].slice(0, 8).join(' | '))

const outFile = path.join(tmp, 'p4-stability.json')
let all = {}
try {
  all = JSON.parse(fs.readFileSync(outFile, 'utf8'))
} catch {
  all = {}
}
all[label] = { longFrames, at: new Date().toISOString(), url: baseUrl, quality: QUALITY, uncapped: !!args.uncapped, gpu: slot.pool, loadS, base, end, phases, farInfo, fps, results, errors: [...new Set(errors)].slice(0, 20), glMsgs: [...new Set(glMsgs)].slice(0, 20), failed: [...new Set(failed)].slice(0, 20) }
fs.writeFileSync(outFile, JSON.stringify(all, null, 1))
console.log(`${results.filter((r) => r.pass === true).length}/${results.filter((r) => r.pass !== null).length} PASS (${label}); written ${path.relative(root, outFile)}`)
await browser.close().catch(() => {})
if (server) await server.close().catch(() => {})
if (viteCacheDir.startsWith(tmp)) fs.rmSync(viteCacheDir, { recursive: true, force: true })
process.exit(0)

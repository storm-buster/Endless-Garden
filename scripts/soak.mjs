#!/usr/bin/env node
/**
 * Streaming soak test: long-distance exploration, hitch detection and leak detection.
 *
 *   node scripts/soak.mjs [--quality high] [--time 12] [--walk 40] [--speed 6] [--jumps 8]
 *                         [--world garden|inverted] [--switch 9]   (toggle the world every 9 s while walking)
 *
 * 1. Loads the garden (capture mode), waits until every subsystem is ready.
 * 2. WALK: moves the camera continuously in a straight line at --speed m/s for --walk
 *    seconds (driven by a requestAnimationFrame loop inside the page through
 *    window.__garden.teleport), sampling fps, worst frame time and renderer memory.
 * 3. JUMPS: teleports to --jumps far-away places (up to ~60 km), waits, samples memory and
 *    takes a screenshot at the farthest one (checks float precision far from the origin).
 * 4. Writes tests/screenshots/soak-<quality>.report.json and prints a summary. Exit code 1
 *    when geometry/texture counts keep growing (leak) or the page logged errors.
 *
 * Everything stays inside the project (browsers in node_modules, temp in ./.tmp).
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
const quality = typeof args.quality === 'string' ? args.quality : 'high'
const hour = Number(args.time ?? 12)
const walkSeconds = Number(args.walk ?? 40)
const speed = Number(args.speed ?? 6)
const jumps = Number(args.jumps ?? 8)
const startWorld = args.world === 'inverted' ? 'inverted' : 'garden'
const switchEvery = Number(args.switch ?? 0)
const tag = `${quality}${startWorld === 'inverted' ? '-inverted' : ''}${switchEvery > 0 ? '-switch' : ''}`
const width = Number(args.width ?? 1280)
const height = Number(args.height ?? 720)
const outDir = path.join(root, 'tests', 'screenshots')
fs.mkdirSync(outDir, { recursive: true })

const viteCacheDir = path.join(tmp, `vite-cache-soak-${process.pid}`)
const { createServer } = await import('vite')
const server = await createServer({
  root,
  cacheDir: viteCacheDir,
  logLevel: 'warn',
  clearScreen: false,
  server: { port: 5900 + Math.floor(Math.random() * 90), strictPort: false, host: '127.0.0.1' },
})
await server.listen()
const baseUrl = (server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5173/').replace(/\/$/, '')

await acquireGpuSlot(root, 'soak.mjs', args.igpu ? ['igpu'] : ['dgpu'])
const { chromium } = await import('playwright-core')
const browser = await chromium.launch({
  headless: true,
  args: [
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--enable-precise-memory-info',
    // dual-GPU laptops: render on the discrete GPU (--igpu opts out)
    ...(args.igpu ? [] : ['--force_high_performance_gpu']),
  ],
})
const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })).newPage()
const logs = []
page.on('console', (m) => {
  const t = m.text()
  if (t.includes('THREE.Clock: This module has been deprecated')) return
  if (m.type() === 'error' || m.type() === 'warning') logs.push(`[${m.type()}] ${t}`)
})
page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`))

async function waitReady(ms = 90000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    if (await page.evaluate(() => !!window.__garden?.ready).catch(() => false)) return true
    await page.waitForTimeout(250)
  }
  return false
}

const sample = () =>
  page.evaluate(() => {
    const g = window.__garden
    const mem = performance.memory
    return {
      ...(g?.info ?? {}),
      cam: g?.camera?.(),
      heapMB: mem ? Math.round((mem.usedJSHeapSize / 1048576) * 10) / 10 : null,
    }
  })

const report = { quality, hour, world: startWorld, switchEvery, walk: [], jumps: [], logs: [] }
let exitCode = 0
try {
  const url = `${baseUrl}/?capture=1&freeze=1&ui=0&audio=0&quality=${quality}&time=${hour}&world=${startWorld}`
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
  if (!(await waitReady())) console.warn('scene never reported ready')
  await page.waitForTimeout(1500)
  report.baseline = await sample()
  console.log('baseline', JSON.stringify(report.baseline))

  // ---- WALK: continuous movement driven from inside the page
  await page.evaluate(
    ({ speed }) => {
      const g = window.__garden
      const start = g.camera()
      let x = start.x
      let z = start.z
      let last = performance.now()
      const heading = start.yaw
      window.__soakWalk = true
      const step = (now) => {
        if (!window.__soakWalk) return
        const dt = Math.min(0.1, (now - last) / 1000)
        last = now
        x += -Math.sin(heading) * speed * dt
        z += -Math.cos(heading) * speed * dt
        g.teleport(x, z)
        requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    },
    { speed },
  )
  for (let s = 0; s < walkSeconds; s++) {
    await page.waitForTimeout(1000)
    if (switchEvery > 0 && s > 0 && s % switchEvery === 0) await page.evaluate(() => window.__garden.world.toggle())
    const smp = await sample()
    smp.world = await page.evaluate(() => window.__garden.world.state())
    report.walk.push(smp)
  }
  await page.evaluate(() => {
    window.__soakWalk = false
  })
  const fpsList = report.walk.map((s) => s.fps).filter((v) => typeof v === 'number')
  const worstList = report.walk.map((s) => s.worstFrameMs).filter((v) => typeof v === 'number')
  report.walkSummary = {
    distance: Math.round(walkSeconds * speed),
    avgFps: Math.round((fpsList.reduce((a, b) => a + b, 0) / Math.max(1, fpsList.length)) * 10) / 10,
    minFps: Math.min(...fpsList),
    worstFrameMs: Math.max(...worstList),
    p90WorstFrameMs: [...worstList].sort((a, b) => a - b)[Math.floor(worstList.length * 0.9)] ?? null,
  }
  console.log('walk', JSON.stringify(report.walkSummary))

  // ---- JUMPS: far teleports
  for (let j = 1; j <= jumps; j++) {
    const r = 1500 * j * j
    const a = j * 2.399963
    const x = Math.round(Math.cos(a) * r)
    const z = Math.round(Math.sin(a) * r)
    await page.evaluate(({ x, z }) => window.__garden.teleport(x, z), { x, z })
    await page.waitForTimeout(4000)
    const smp = await sample()
    report.jumps.push({ x, z, ...smp })
    console.log(`jump ${j} → (${x}, ${z})  geometries ${smp.geometries} textures ${smp.textures} calls ${smp.calls} heap ${smp.heapMB} MB`)
    if (j === jumps) {
      const file = path.join(outDir, `soak-${tag}-far.png`)
      await page.screenshot({ path: file })
      report.farScreenshot = path.relative(root, file)
    }
  }
  // come back home and compare with the baseline (counts must return to a similar level)
  await page.evaluate(() => window.__garden.teleport(0, 0))
  await page.waitForTimeout(5000)
  report.home = await sample()
  const g0 = report.baseline.geometries ?? 0
  const g1 = report.home.geometries ?? 0
  const t0 = report.baseline.textures ?? 0
  const t1 = report.home.textures ?? 0
  report.leakCheck = { geometriesBaseline: g0, geometriesHome: g1, texturesBaseline: t0, texturesHome: t1 }
  console.log('leak check', JSON.stringify(report.leakCheck))
  if (g1 > g0 * 1.5 + 20 || t1 > t0 + 4) {
    console.warn('possible GPU resource leak')
    exitCode = 1
  }
} catch (e) {
  console.error('soak failed:', e)
  exitCode = 1
} finally {
  report.logs = [...new Set(logs)]
  if (report.logs.some((l) => l.startsWith('[error]') || l.startsWith('[pageerror]'))) exitCode = 1
  fs.writeFileSync(path.join(outDir, `soak-${tag}.report.json`), JSON.stringify(report, null, 2))
  if (report.logs.length) {
    console.log(`${report.logs.length} console message(s):`)
    for (const l of report.logs.slice(0, 30)) console.log('  ' + l.slice(0, 400))
  }
  await browser.close().catch(() => {})
  await server.close().catch(() => {})
  fs.rmSync(viteCacheDir, { recursive: true, force: true })
}
process.exit(exitCode)

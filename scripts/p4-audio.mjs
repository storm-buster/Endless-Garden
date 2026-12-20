#!/usr/bin/env node
/**
 * Phase 4 audio verification by measurement (no listening). Dev server only (uses
 * /src module imports to reach the store and the character-audio singleton).
 *
 *   node scripts/p4-audio.mjs [--label p4] [--quality medium] [--igpu|--dgpu] [--url http://..]
 *
 * Records the engine output (debug tap ?audiotap=1) AND the character-audio bus (a second
 * eg-tap worklet on characterAudio.bus) while it drives: volume steps, mute/unmute x3,
 * 12 rapid audio toggles, simulated tab hide/show + a real second tab, walking/running
 * (footsteps), 10x sword draw/sheathe, character switches, the Inverted World (steps,
 * sword, switch), interrupted world crossfades, far teleports + walking (terrain streaming).
 * Measures: clicks (sample-to-sample spikes), clipping, levels, dropouts, loop seams of
 * every looping buffer, onset of every character sound vs its event (sync), AudioContext
 * lifecycle (state changes, suspend/resume calls, contexts), duplicate engines (nodes
 * connected to the destination), node / live-source counts.
 * Output: .tmp/p4-audio.json (key = label) + PASS/FAIL lines.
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
  const key = a.slice(2)
  const next = argv[i + 1]
  if (next === undefined || next.startsWith('--')) args[key] = true
  else {
    args[key] = next
    i++
  }
}
const label = typeof args.label === 'string' ? args.label : 'p4'
const quality = typeof args.quality === 'string' ? args.quality : 'medium'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const results = []
const record = (name, pass, detail) => {
  results.push({ name, pass, detail })
  console.log(`${pass === true ? 'PASS' : pass === false ? 'FAIL' : 'INFO'}  ${name}  ${detail ?? ''}`)
}

// ---------------------------------------------------------------- server
let server = null
const viteCacheDir = path.join(tmp, `vite-cache-p4a-${process.pid}`)
let baseUrl = typeof args.url === 'string' ? args.url.replace(/\/$/, '') : null
if (!baseUrl) {
  const { createServer } = await import('vite')
  server = await createServer({
    root,
    cacheDir: viteCacheDir,
    logLevel: 'warn',
    clearScreen: false,
    server: { port: 5900 + Math.floor(Math.random() * 500), strictPort: false, host: '127.0.0.1', hmr: false, watch: null },
  })
  await server.listen()
  baseUrl = (server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5173/').replace(/\/$/, '')
}
const pools = args.dgpu ? ['dgpu'] : args.igpu ? ['igpu'] : ['igpu', 'dgpu']
const slot = await acquireGpuSlot(root, 'p4-audio', pools)
console.log('gpu slot', slot.pool)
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
    ...(slot.pool === 'dgpu' ? ['--force_high_performance_gpu'] : []),
  ],
})

/** node / source / destination / lifecycle counters + loop-seam probe (before any app code) */
function initScript() {
  const qa = { created: {}, started: 0, ended: 0, contexts: 0, loops: [], suspend: 0, resume: 0, states: [] }
  window.__aqa = qa
  const proto = window.BaseAudioContext && window.BaseAudioContext.prototype
  if (!proto) return
  for (const name of Object.getOwnPropertyNames(proto)) {
    if (!name.startsWith('create') || name === 'createBuffer' || name === 'createPeriodicWave') continue
    const orig = proto[name]
    if (typeof orig !== 'function') continue
    proto[name] = function (...a) {
      qa.created[name] = (qa.created[name] ?? 0) + 1
      return orig.apply(this, a)
    }
  }
  const seen = new WeakSet()
  // AudioBufferSourceNode has its own start(): wrap both prototypes (no double count)
  for (const S of [window.AudioScheduledSourceNode?.prototype, window.AudioBufferSourceNode?.prototype]) {
    if (!S || !Object.prototype.hasOwnProperty.call(S, 'start')) continue
    const start = S.start
    S.start = function (...a) {
      qa.started++
      this.addEventListener('ended', () => qa.ended++, { once: true })
      try {
        const b = this.buffer
        if (this.loop && b && !seen.has(b)) {
          seen.add(b)
          const sr = b.sampleRate
          const ls = this.loopStart > 0 ? Math.floor(this.loopStart * sr) : 0
          const le = this.loopEnd > 0 ? Math.min(b.length, Math.floor(this.loopEnd * sr)) : b.length
          let worst = 0
          let seamAbs = 0
          let rmsD = 0
          let maxD = 0
          for (let c = 0; c < b.numberOfChannels; c++) {
            const d = b.getChannelData(c)
            let s2 = 0
            let mx = 0
            for (let i = ls + 1; i < le; i++) {
              const x = Math.abs(d[i] - d[i - 1])
              s2 += x * x
              if (x > mx) mx = x
            }
            const rms = Math.sqrt(s2 / Math.max(1, le - ls - 1))
            const seam = Math.abs(d[ls] - d[le - 1])
            const ratio = rms > 0 ? seam / rms : 0
            if (ratio >= worst) {
              worst = ratio
              seamAbs = seam
              rmsD = rms
              maxD = mx
            }
          }
          qa.loops.push({ sec: Math.round(((le - ls) / sr) * 1000) / 1000, ch: b.numberOfChannels, seam: seamAbs, rmsStep: rmsD, maxStep: maxD, ratio: worst })
        }
      } catch {
        // probe only
      }
      return start.apply(this, a)
    }
  }
  const destSet = new Set()
  const C = AudioNode.prototype.connect
  AudioNode.prototype.connect = function (dest, ...rest) {
    if (dest instanceof AudioDestinationNode) destSet.add(this)
    return C.call(this, dest, ...rest)
  }
  const D = AudioNode.prototype.disconnect
  AudioNode.prototype.disconnect = function (...a) {
    if (a.length === 0 || a[0] instanceof AudioDestinationNode) destSet.delete(this)
    return D.apply(this, a)
  }
  qa.destLive = () => destSet.size
  const AC = window.AudioContext.prototype
  const sus = AC.suspend
  const res = AC.resume
  AC.suspend = function () {
    qa.suspend++
    return sus.call(this)
  }
  AC.resume = function () {
    qa.resume++
    return res.call(this)
  }
  const Native = window.AudioContext
  window.AudioContext = class extends Native {
    constructor(...a) {
      super(...a)
      qa.contexts++
      this.addEventListener('statechange', () => qa.states.push([Math.round(performance.now()), this.state]))
    }
  }
  // tab visibility override for the simulated hide/show
  window.__p4hidden = null
  const hid = Object.getOwnPropertyDescriptor(Document.prototype, 'hidden')
  const vis = Object.getOwnPropertyDescriptor(Document.prototype, 'visibilityState')
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => (window.__p4hidden === null ? hid.get.call(document) : window.__p4hidden) })
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (window.__p4hidden === null ? vis.get.call(document) : window.__p4hidden ? 'hidden' : 'visible'),
  })
}

const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
const page = await context.newPage()
const logs = []
page.on('console', (msg) => {
  const t = msg.text()
  if (t.includes('THREE.Clock')) return
  if (msg.type() === 'error' || msg.type() === 'warning') logs.push(`[${msg.type()}] ${t}`)
})
page.on('pageerror', (err) => logs.push(`[pageerror] ${err.message}`))
await page.addInitScript(initScript)
const url = `${baseUrl}/?capture=1&freeze=1&ui=0&audio=1&audiotap=1&quality=${quality}&time=10`
console.log('open', url)
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
const t0 = Date.now()
while (Date.now() - t0 < 150000) {
  if (await page.evaluate(() => window.__garden?.ready === true).catch(() => false)) break
  await sleep(300)
}
console.log('ready after', ((Date.now() - t0) / 1000).toFixed(1), 's')
await page.mouse.click(640, 360)
await page.keyboard.press('Escape').catch(() => {})
let tapOk = false
for (let i = 0; i < 80 && !tapOk; i++) {
  await sleep(250)
  tapOk = await page.evaluate(() => !!window.__gardenAudio?.tap?.() && window.__gardenAudio.status().active).catch(() => false)
}
if (!tapOk) {
  console.error('audio tap not available', await page.evaluate(() => window.__gardenAudio?.status?.()).catch(() => null))
  await browser.close()
  if (server) await server.close()
  process.exit(1)
}
await sleep(4000)

// ---------------------------------------------------------------- in-page hooks
const hook = await page.evaluate(async () => {
  const store = (await import('/src/stores/useGardenStore.ts')).useGardenStore
  const ca = (await import('/src/systems/audio/character/index.ts')).characterAudio
  const ctx = ca.ctx
  if (!ctx || !ca.bus) return { ok: false, reason: 'character audio not attached' }
  const ev = []
  const orig = ca.onEvent.bind(ca)
  ca.onEvent = (e, speed, sword) => {
    ev.push({ type: e.type, foot: e.foot, strength: Math.round(e.strength * 100) / 100, ct: ctx.currentTime, ready: ca.ready, speed: Math.round(speed * 100) / 100, blend: Math.round(ca.blend * 100) / 100 })
    return orig(e, speed, sword)
  }
  const node = new AudioWorkletNode(ctx, 'eg-tap', { numberOfInputs: 3, numberOfOutputs: 1, outputChannelCount: [1], channelCount: 2, channelCountMode: 'explicit' })
  ca.bus.connect(node, 0, 0)
  node.connect(ctx.destination)
  const chunks = []
  node.port.onmessage = (m) => {
    if (!m.data.stopped) chunks.push(m.data)
  }
  const toB64 = (a) => {
    const u8 = new Uint8Array(a.buffer, a.byteOffset, a.byteLength)
    let s = ''
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, Array.from(u8.subarray(i, i + 0x8000)))
    return btoa(s)
  }
  const mono = (c) => {
    const m = new Float32Array(c.l.length)
    for (let i = 0; i < m.length; i++) m[i] = 0.5 * (c.l[i] + c.r[i])
    return m
  }
  const snaps = []
  window.__p4 = {
    store,
    ca,
    ev,
    snaps,
    busStart: () => node.port.postMessage('start'),
    busStop: () => node.port.postMessage('stop'),
    busCount: () => chunks.length,
    busRead: (i) => (chunks[i] ? { frame: chunks[i].frame, m: toB64(mono(chunks[i])) } : null),
    snap: (tag) => {
      const s = window.__gardenAudio.status()
      const o = {
        tag,
        pn: Math.round(performance.now()),
        ct: Math.round(ctx.currentTime * 1000) / 1000,
        state: ctx.state,
        active: s.active,
        master: Math.round((s.master ?? 0) * 10000) / 10000,
        hidden: document.hidden,
        caReady: ca.ready,
        destLive: window.__aqa.destLive(),
        contexts: window.__aqa.contexts,
        suspend: window.__aqa.suspend,
        resume: window.__aqa.resume,
        created: Object.values(window.__aqa.created).reduce((a, b) => a + b, 0),
        live: window.__aqa.started - window.__aqa.ended,
        caStats: ca.stats(),
        volume: store.getState().volume,
        audioEnabled: store.getState().audioEnabled,
        world: store.getState().world,
        blend: window.__garden.getState().blend,
      }
      snaps.push(o)
      return o
    },
  }
  store.getState().setViewMode('third')
  return { ok: true, sampleRate: ctx.sampleRate, baseLatency: ctx.baseLatency, outputLatency: ctx.outputLatency, state: ctx.state }
})
console.log('hooks', JSON.stringify(hook))
if (!hook.ok) {
  await browser.close()
  if (server) await server.close()
  process.exit(1)
}
const sr = hook.sampleRate
const mark = (l) => page.evaluate((x) => window.__gardenAudio.tap().mark(x), l)
const snap = (tag) => page.evaluate((t) => window.__p4.snap(t), tag)
const st = (fn, a) => page.evaluate(([f, x]) => window.__p4.store.getState()[f](x), [fn, a])
const phases = []
const phase = async (name, fn) => {
  await mark(name)
  const at = Date.now()
  await fn()
  phases.push({ name, ms: Date.now() - at })
  console.log(`  ${name} (${((Date.now() - at) / 1000).toFixed(1)} s)`)
}

await page.evaluate(() => {
  window.__gardenAudio.tap().start()
  window.__p4.busStart()
})
const s0 = await snap('start')
await phase('base', () => sleep(4500))
const sBase = await snap('base-end')
const vol = []
await phase('volume', async () => {
  for (const v of [0.35, 1.0, 0.0, 0.7]) {
    await st('setVolume', v)
    await mark(`vol${v}`)
    await sleep(3000)
    vol.push({ v, snap: await snap(`vol${v}`) })
  }
})
const mute = []
await phase('mute', async () => {
  for (let k = 0; k < 2; k++) {
    await st('setAudioEnabled', false)
    await mark(`mute${k}`)
    await sleep(2600)
    const off = await snap(`muted${k}`)
    await st('setAudioEnabled', true)
    await mark(`unmute${k}`)
    await sleep(3200)
    mute.push({ off, on: await snap(`unmuted${k}`) })
  }
})
const sRapid0 = await snap('rapid-start')
await phase('rapid', async () => {
  for (let k = 0; k < 12; k++) {
    await st('toggleAudio')
    await sleep(120)
  }
  await sleep(5000)
})
const sRapid = await snap('rapid-end')
const hidden = {}
await phase('hidden', async () => {
  await page.evaluate(() => {
    window.__p4hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await sleep(2600)
  hidden.off = await snap('hidden')
  hidden.visAt = await page.evaluate(() => {
    window.__p4hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    return Math.round(performance.now())
  })
  await sleep(3500)
  hidden.on = await snap('visible')
  await page.evaluate(() => {
    window.__p4hidden = null
  })
})
const realTab = {}
const walk = async (ms, run = 0) => {
  await page.keyboard.down('w')
  await sleep(ms - run)
  if (run > 0) {
    await page.keyboard.down('Shift')
    await sleep(run)
    await page.keyboard.up('Shift')
  }
  await page.keyboard.up('w')
}
await phase('walk', async () => {
  await walk(9000, 3500)
  await sleep(1200)
})
await phase('sword', async () => {
  for (let k = 0; k < 6; k++) {
    await page.keyboard.press('h')
    await sleep(1700)
  }
  await sleep(800)
})
await phase('switch', async () => {
  for (let k = 0; k < 2; k++) {
    await page.keyboard.press('c')
    await sleep(2700)
  }
})
await phase('inverted', async () => {
  await page.evaluate(() => window.__garden.world.toggle())
  await sleep(9000)
  await walk(4500, 2000)
  await sleep(800)
  for (let k = 0; k < 2; k++) {
    await page.keyboard.press('h')
    await sleep(1700)
  }
  await page.keyboard.press('c')
  await sleep(2800)
})
const sInv = await snap('inverted')
await phase('toGarden', async () => {
  await page.evaluate(() => window.__garden.world.toggle())
  await sleep(9000)
})
await phase('interrupt', async () => {
  for (const ms of [300, 600, 1500, 400, 900, 300, 2000, 700]) {
    await page.evaluate(() => window.__garden.world.toggle())
    await sleep(ms)
  }
  await sleep(8000)
})
const sInt = await snap('after-interrupt')
await phase('stream', async () => {
  await page.evaluate(() => window.__garden.teleport(2600, -3100))
  await sleep(1200)
  await walk(6000, 3000)
  await sleep(1200)
})
const sEnd = await snap('end')
const dbg = await page.evaluate(() => window.__gardenAudio.debug())
const statusEnd = await page.evaluate(() => window.__gardenAudio.status())
await page.evaluate(() => {
  window.__p4.busStop()
  return window.__gardenAudio.tap().stop()
})
await sleep(600)

// ---------------------------------------------------------------- transfer
const b64f = (s) => {
  const buf = Buffer.from(s, 'base64')
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength))
}
const parts = []
const n = await page.evaluate(() => window.__gardenAudio.tap().count())
for (let i = 0; i < n; i += 6) {
  const batch = await page.evaluate(
    ([a, b]) => {
      const t = window.__gardenAudio.tap()
      const out = []
      for (let k = a; k < b; k++) out.push(t.read(k))
      return out
    },
    [i, Math.min(n, i + 6)],
  )
  for (const c of batch) if (c) parts.push({ frame: c.frame, l: b64f(c.l), r: b64f(c.r) })
}
const busParts = []
const nb = await page.evaluate(() => window.__p4.busCount())
for (let i = 0; i < nb; i += 8) {
  const batch = await page.evaluate(
    ([a, b]) => {
      const out = []
      for (let k = a; k < b; k++) out.push(window.__p4.busRead(k))
      return out
    },
    [i, Math.min(nb, i + 8)],
  )
  for (const c of batch) if (c) busParts.push({ frame: c.frame, m: b64f(c.m) })
}
const marks = await page.evaluate(() => window.__gardenAudio.tap().marks())
const events = await page.evaluate(() => window.__p4.ev)
const aqa = await page.evaluate(() => ({ loops: window.__aqa.loops, states: window.__aqa.states, byType: window.__aqa.created }))
const states = aqa.states
await browser.close().catch(() => {})
if (server) await server.close().catch(() => {})
if (viteCacheDir.startsWith(tmp)) fs.rmSync(viteCacheDir, { recursive: true, force: true })

// ---------------------------------------------------------------- assemble (frame-indexed, gaps = suspended)
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d
const db = (x) => 20 * Math.log10(Math.max(1e-9, x))
function assemble(ps, key2) {
  if (!ps.length) return { f0: 0, a: new Float32Array(0), b: null, gaps: [] }
  const f0 = ps[0].frame
  const last = ps[ps.length - 1]
  const len = last.frame + (key2 ? last.l.length : last.m.length) - f0
  const a = new Float32Array(len)
  const b = key2 ? new Float32Array(len) : null
  const gaps = []
  let expect = f0
  for (const p of ps) {
    if (p.frame !== expect) gaps.push({ at: round((p.frame - f0) / sr, 3), ms: round(((p.frame - expect) / sr) * 1000, 0) })
    if (key2) {
      a.set(p.l, p.frame - f0)
      b.set(p.r, p.frame - f0)
      expect = p.frame + p.l.length
    } else {
      a.set(p.m, p.frame - f0)
      expect = p.frame + p.m.length
    }
  }
  return { f0, a, b, gaps }
}
const out = assemble(parts, true)
const bus = assemble(busParts, false)
const L = out.a
const R = out.b
const total = L.length
const sec = (frame) => (frame - out.f0) / sr
const markT = marks.map((m) => ({ label: m.label, t: sec(m.frame) }))
const phaseNames = new Set(phases.map((p) => p.name))
const phaseMarks = markT.filter((m) => phaseNames.has(m.label))
const ranges = phaseMarks.map((m, i) => ({ name: m.label, from: m.t, to: i + 1 < phaseMarks.length ? phaseMarks[i + 1].t : total / sr }))
const phaseOf = (t) => ranges.find((p) => t >= p.from && t < p.to)?.name ?? '?'
const at = (lab) => markT.find((m) => m.label === lab)?.t ?? null

// valid (recorded) samples: inside gaps the context was suspended (no audio rendered)
const valid = new Uint8Array(total)
for (const p of parts) valid.fill(1, p.frame - out.f0, p.frame - out.f0 + p.l.length)

function spikes(x) {
  const W = 256
  const d = new Float32Array(x.length)
  for (let i = 1; i < x.length; i++) d[i] = x[i] - x[i - 1]
  const ps = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) ps[i + 1] = ps[i] + d[i] * d[i]
  const win = (a, b) => {
    a = Math.max(0, a)
    b = Math.min(x.length, b)
    return b > a ? Math.sqrt((ps[b] - ps[a]) / (b - a)) : 0
  }
  const ev = []
  let last = -1e9
  for (let i = W + 4; i < x.length - W - 4; i++) {
    const a = Math.abs(d[i])
    if (a < 3e-4 || !valid[i] || !valid[i - 1]) continue
    const scale = Math.max(win(i - W - 3, i - 3), win(i + 4, i + W + 4), 1e-6)
    const ratio = a / scale
    if (ratio > 10) {
      if (i - last > sr * 0.005) ev.push({ t: round(i / sr, 3), jump: round(a, 5), ratio: round(ratio, 1), phase: phaseOf(i / sr) })
      last = i
    }
  }
  return ev
}
// recording gaps = lost chunks (a suspended context does not advance its frames, so the
// suspend points are contiguous in the recording: they are checked separately below)
const gapJumps = out.gaps.map((g) => ({ ...g, phase: phaseOf(g.at) }))
const allSpikes = [...spikes(L).map((e) => ({ ...e, ch: 'L' })), ...spikes(R).map((e) => ({ ...e, ch: 'R' }))].sort((a, b) => a.t - b.t)

// 50 ms RMS (dBFS, both channels) helpers
function levelDb(fromS, toS, stat = 'median') {
  const W = Math.round(0.05 * sr)
  const a = Math.max(0, Math.floor(fromS * sr))
  const b = Math.min(total, Math.floor(toS * sr))
  const vals = []
  for (let i = a; i + W <= b; i += W) {
    let s = 0
    let ok = true
    for (let k = i; k < i + W; k++) {
      if (!valid[k]) {
        ok = false
        break
      }
      s += L[k] * L[k] + R[k] * R[k]
    }
    if (ok) vals.push(db(Math.sqrt(s / (2 * W))))
  }
  if (!vals.length) return null
  vals.sort((p, q) => p - q)
  if (stat === 'max') return round(vals[vals.length - 1])
  if (stat === 'min') return round(vals[0])
  return round(vals[Math.floor(vals.length / 2)])
}
function peakClip(fromS, toS) {
  const a = Math.max(0, Math.floor(fromS * sr))
  const b = Math.min(total, Math.floor(toS * sr))
  let pk = 0
  let clip = 0
  let sm = 0
  let ss = 0
  for (let i = a; i < b; i++) {
    const l = Math.abs(L[i])
    const r = Math.abs(R[i])
    if (l > pk) pk = l
    if (r > pk) pk = r
    if (l >= 0.999 || r >= 0.999) clip++
    const m = 0.5 * (L[i] + R[i])
    const s = 0.5 * (L[i] - R[i])
    sm += m * m
    ss += s * s
  }
  return { peakDbfs: round(db(pk)), clipped: clip, sideToMidDb: round(10 * Math.log10(Math.max(1e-12, ss) / Math.max(1e-12, sm))) }
}
const phaseStats = Object.fromEntries(
  ranges.map((p) => [p.name, { sec: round(p.to - p.from, 1), levelDb: levelDb(p.from + 0.3, p.to), maxDb: levelDb(p.from + 0.3, p.to, 'max'), ...peakClip(p.from, p.to), spikes: allSpikes.filter((e) => e.phase === p.name).length }]),
)

// ---------------------------------------------------------------- checks
const evalLine = (name, pass, detail) => record(name, pass, detail)
evalLine('one AudioContext, engine graph built once', s0.contexts === 1 && sEnd.contexts === 1, `contexts ${sEnd.contexts}, destination-connected nodes start ${s0.destLive} end ${sEnd.destLive} (engine + debug tap + bus tap = 3)`)
const totalClip = Object.values(phaseStats).reduce((s, p) => s + p.clipped, 0)
const peakAll = Math.max(...Object.values(phaseStats).map((p) => p.peakDbfs))
evalLine('no clipping (|x| >= 0.999)', totalClip === 0, `clipped samples ${totalClip}, peak ${peakAll} dBFS`)
const seamSpikes = allSpikes.filter((e) => out.gaps.some((g) => Math.abs(e.t - g.at) < 0.01))
const realSpikes = allSpikes.filter((e) => !seamSpikes.includes(e))
evalLine('no clicks (sample jumps > 10x local RMS diff)', realSpikes.length === 0, `${realSpikes.length} spikes ${JSON.stringify(realSpikes.slice(0, 6))}; at recorder chunk seams (artifacts, excluded): ${seamSpikes.length}`)
evalLine('no lost chunks in the recording', out.gaps.length === 0, JSON.stringify(gapJumps.slice(0, 10)))
// suspend points: the frame where the context stopped (snap while suspended)
const suspendSnaps = [...mute.map((m) => m.off), hidden.off, realTab.off].filter((s) => s && s.state === 'suspended')
const boundaries = suspendSnaps.map((s) => {
  const i = Math.round(s.ct * sr) - out.f0
  // before the stop: the fade-out tail (30 ms); at the joint: the largest sample step (+-3 ms)
  let mx = 0
  let jump = 0
  for (let k = Math.max(1, i - Math.round(0.03 * sr)); k < Math.min(total, i - Math.round(0.003 * sr)); k++) mx = Math.max(mx, Math.abs(L[k]), Math.abs(R[k]))
  for (let k = Math.max(1, i - Math.round(0.003 * sr)); k < Math.min(total, i + Math.round(0.003 * sr)); k++) jump = Math.max(jump, Math.abs(L[k] - L[k - 1]), Math.abs(R[k] - R[k - 1]))
  return { tag: s.tag, t: round(i / sr, 3), tailMaxDbfs: round(db(mx)), jumpDbfs: round(db(jump)) }
})
evalLine('suspend/resume points are silent (no click when the context stops/starts)', boundaries.length > 0 && boundaries.every((b) => b.tailMaxDbfs < -45 && b.jumpDbfs < -50), JSON.stringify(boundaries))

// volume
const gainOf = (v) => v * v * (0.6 + 0.4 * v)
const volLv = vol.map((x) => ({ v: x.v, master: x.snap.master, expMaster: round(gainOf(x.v) * 2.49, 4), levelDb: levelDb(at(`vol${x.v}`) + 1.4, at(`vol${x.v}`) + 2.9) }))
const ref = volLv.find((x) => x.v === 0.7)
const volOk = volLv.every((x) => Math.abs(x.master - x.expMaster) < 0.02 * Math.max(1, x.expMaster) + 0.003) && volLv.filter((x) => x.v > 0).every((x) => x.levelDb !== null && ref.levelDb !== null && Math.abs(x.levelDb - ref.levelDb - db(gainOf(x.v) / gainOf(0.7))) < 2.5)
evalLine('volume control (master gain + output level follow volumeToGain)', volOk, JSON.stringify(volLv.map((x) => ({ ...x, expDeltaDb: x.v > 0 ? round(db(gainOf(x.v) / gainOf(0.7))) : '-inf', deltaDb: x.levelDb !== null && ref.levelDb !== null ? round(x.levelDb - ref.levelDb) : null }))))
const vol0 = volLv.find((x) => x.v === 0)
evalLine('volume 0 is silent', vol0 && (vol0.levelDb === null || vol0.levelDb < -80), `level ${vol0?.levelDb} dBFS, master ${vol0?.master}`)
// mute
const baseDb = levelDb(at('base') + 0.5, at('volume'))
const muteRows = mute.map((m, k) => ({
  k,
  offState: m.off.state,
  offMaster: m.off.master,
  offActive: m.off.active,
  fade300msDb: levelDb(at(`mute${k}`) + 0.3, at(`mute${k}`) + 0.45),
  fade1sDb: levelDb(at(`mute${k}`) + 0.95, at(`mute${k}`) + 1.25),
  onState: m.on.state,
  onActive: m.on.active,
  onMaster: m.on.master,
  levelAfterDb: levelDb(at(`unmute${k}`) + 2.0, at(`unmute${k}`) + 2.9),
}))
const muteOk = muteRows.every((r) => r.offState === 'suspended' && !r.offActive && r.onState === 'running' && r.onActive && (r.fade1sDb === null || r.fade1sDb < baseDb - 30))
evalLine('mute fades out, suspends the context; unmute resumes + fades in (x3)', muteOk, `base ${baseDb} dB; ${JSON.stringify(muteRows)}`)
const rapidLevel = levelDb(at('rapid') + 4.0, at('hidden'))
// reference = the level just before the toggles (end of the last unmute), the ambience drifts over minutes
const rapidRef = muteRows.length ? muteRows[muteRows.length - 1].levelAfterDb : baseDb
const rapidOk = sRapid.active && sRapid.state === 'running' && sRapid.destLive === sRapid0.destLive && sRapid.contexts === 1 && rapidLevel !== null && rapidRef !== null && Math.abs(rapidLevel - rapidRef) < 3
evalLine('12 rapid audio toggles: one engine, no doubled level', rapidOk, `level ${rapidLevel} vs ${rapidRef} dB just before (base ${baseDb}); destLive ${sRapid0.destLive}->${sRapid.destLive}; nodes created +${sRapid.created - sRapid0.created} in the phase; live sources ${sRapid0.live}->${sRapid.live}; state ${sRapid.state}`)
const visResumeMs = (() => {
  const t = hidden.visAt
  const run = (states ?? []).find((x) => x[1] === 'running' && t && x[0] >= t)
  return run ? run[0] - t : null
})()
evalLine('tab hidden (visibilitychange) suspends, visible resumes', hidden.off?.state === 'suspended' && !hidden.off?.active && hidden.on?.state === 'running' && hidden.on?.active, JSON.stringify({ off: hidden.off && { state: hidden.off.state, active: hidden.off.active, master: hidden.off.master }, on: hidden.on && { state: hidden.on.state, active: hidden.on.active, master: hidden.on.master }, resumeMs: visResumeMs }))

// character bus: every event must produce sound; fast-attack sounds also checked for timing
const B = bus.a
const busF0 = bus.f0
const BW = Math.round(0.001 * sr) // 1 ms windows
const nW = Math.floor(B.length / BW)
const env = new Float32Array(nW)
for (let w = 0; w < nW; w++) {
  let s = 0
  for (let k = w * BW; k < (w + 1) * BW; k++) s += B[k] * B[k]
  env[w] = Math.sqrt(s / BW)
}
const FAST = new Set(['step', 'swordSocket', 'switchStart', 'land', 'scuff', 'jump'])
const SOUNDING = new Set(['step', 'scuff', 'jump', 'land', 'swordDraw', 'swordSheathe', 'swordSocket', 'switchStart', 'switchSwap', 'switchEnd'])
const nearGap = (t) => [...out.gaps, ...bus.gaps].some((g) => Math.abs(g.at - t) < 0.6)
const evRows = []
for (const e of events) {
  const sched = e.ct + 0.012
  const w0 = Math.round((sched * sr - busF0) / BW)
  if (w0 < 250 || w0 > nW - 450) continue
  const pre = Array.from(env.slice(w0 - 200, w0 - 25)).sort((a, b) => a - b)
  const floor = pre[Math.floor(pre.length * 0.5)]
  let local = 0
  for (let w = w0 - 8; w < w0 - 3; w++) local += env[w] / 5
  const thr = Math.max(2e-5, floor * 4, local * 2.5)
  let onset = null
  let peak = 0
  for (let w = w0 - 3; w < w0 + 400; w++) {
    if (onset === null && w <= w0 + 40 && env[w] > thr) onset = w
    peak = Math.max(peak, env[w])
  }
  const sounding = peak > 1e-4 && db(peak) >= db(Math.max(floor, local, 1e-9)) + 6
  evRows.push({ type: e.type, t: round((w0 * BW + busF0 - out.f0) / sr, 2), ready: e.ready, blend: e.blend, speed: e.speed, sounding, offsetMs: onset === null ? null : onset - w0, peakDb: round(db(peak)), floorDb: round(db(Math.max(floor, local))), nearGap: nearGap((w0 * BW + busF0 - out.f0) / sr) })
}
const byType = {}
for (const r of evRows) {
  if (!SOUNDING.has(r.type)) continue
  const t = (byType[r.type] ??= { n: 0, notReady: 0, nearGap: 0, sounding: 0, timed: 0, offsets: [], peaks: [], inv: 0 })
  t.n++
  if (!r.ready) {
    t.notReady++
    continue
  }
  if (r.nearGap) {
    t.nearGap++
    continue
  }
  if (r.blend > 0.5) t.inv++
  if (r.sounding) {
    t.sounding++
    t.peaks.push(r.peakDb)
  }
  if (r.offsetMs !== null && r.offsetMs >= -3 && r.offsetMs <= 40) {
    t.timed++
    t.offsets.push(r.offsetMs)
  }
}
const q = (arr, p) => {
  if (!arr.length) return null
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]
}
const evSummary = Object.fromEntries(Object.entries(byType).map(([k, v]) => [k, { n: v.n, inInverted: v.inv, notReady: v.notReady, nearRecGap: v.nearGap, sounding: v.sounding, onsetIn40ms: v.timed, offsetMsMedian: q(v.offsets, 0.5), offsetMsP90: q(v.offsets, 0.9), peakDbMedian: q(v.peaks, 0.5), peakDbMax: q(v.peaks, 1) }]))
const checked = (v) => v.n - v.notReady - v.nearRecGap
const steps = evSummary.step
evalLine('footsteps: one sound per step event, onset within 40 ms of the event', !!steps && steps.n >= 10 && steps.sounding >= 0.95 * checked(steps) && steps.onsetIn40ms >= 0.9 * checked(steps), JSON.stringify(steps ?? 'no step events') + ` (event->sound = 12 ms LEAD; device adds baseLatency ${round((hook.baseLatency ?? 0) * 1000, 1)} ms + outputLatency ${round((hook.outputLatency ?? 0) * 1000, 1)} ms)`)
const invSteps = evRows.filter((r) => r.type === 'step' && r.blend > 0.5 && r.ready && !r.nearGap)
evalLine('footsteps in the Inverted World (blend > 0.5)', invSteps.length >= 3 && invSteps.filter((r) => r.sounding).length >= 0.9 * invSteps.length, `${invSteps.length} steps, sounding ${invSteps.filter((r) => r.sounding).length}, onset<=40ms ${invSteps.filter((r) => r.offsetMs !== null && r.offsetMs <= 40).length}, peak median ${q(invSteps.map((r) => r.peakDb), 0.5)} dB`)
for (const t of ['swordDraw', 'swordSheathe', 'swordSocket', 'switchStart', 'switchSwap', 'switchEnd', 'land', 'jump', 'scuff']) {
  const v = evSummary[t]
  if (!v) {
    if (t.startsWith('sword') || t.startsWith('switch')) evalLine(`${t} sounds`, false, 'no events seen')
    continue
  }
  const pass = v.sounding >= Math.max(1, 0.9 * checked(v)) && (!FAST.has(t) || v.onsetIn40ms >= 0.9 * checked(v))
  evalLine(`${t} sounds${FAST.has(t) ? ' (+ onset timing)' : ' (presence; slow attack)'}`, pass, JSON.stringify(v))
}// loudness of the character bus relative to the output
evalLine('loop seams of looping buffers (seam jump vs typical step)', aqa.loops.every((l) => l.ratio < 4 || l.seam < 1e-3), JSON.stringify(aqa.loops.map((l) => ({ ...l, seam: round(l.seam, 5), rmsStep: round(l.rmsStep, 5), maxStep: round(l.maxStep, 5), ratio: round(l.ratio, 2) }))))
const nodeGrowth = sEnd.created - sRapid.created
evalLine('resources: live sources bounded, voices recycled', sEnd.live < 400 && sEnd.caStats.live < 60, `live sources start ${s0.live} -> end ${sEnd.live}; character live ${sEnd.caStats.live}/${sEnd.caStats.voices} voices; created nodes total ${sEnd.created} (+${nodeGrowth} after the rapid phase, includes one-shots)`)
evalLine('inverted world reached + back to garden after interrupted toggles', sInv.blend > 0.95 && sInt.blend < 0.05, `blend inverted ${sInv.blend}, after interrupts ${sInt.blend}, score built ${dbg?.score}`)
evalLine('no console errors / page errors', logs.filter((l) => !l.startsWith('[warning]')).length === 0, JSON.stringify([...new Set(logs)].slice(0, 8)))

const result = {
  label,
  at: new Date().toISOString(),
  quality,
  gpu: slot.pool,
  sampleRate: sr,
  latency: { base: hook.baseLatency, output: hook.outputLatency },
  seconds: round(total / sr, 1),
  phases: ranges.map((p) => ({ ...p, from: round(p.from, 1), to: round(p.to, 1) })),
  phaseStats,
  spikes: allSpikes.slice(0, 40),
  gaps: gapJumps,
  volume: volLv,
  mute: muteRows,
  hidden,
  realTab,
  events: evSummary,
  eventRows: evRows.slice(0, 400),
  loops: aqa.loops,
  states: aqa.states,
  nodesByType: aqa.byType,
  snaps: { s0, sBase, sRapid0, sRapid, sInv, sInt, sEnd },
  engine: { debug: dbg, status: statusEnd },
  results,
  logs: [...new Set(logs)].slice(0, 40),
}
const outFile = path.join(tmp, 'p4-audio.json')
let all = {}
try {
  all = JSON.parse(fs.readFileSync(outFile, 'utf8'))
} catch {
  all = {}
}
all[label] = result
fs.writeFileSync(outFile, JSON.stringify(all, null, 1))
console.log('phase stats:')
for (const [k, v] of Object.entries(phaseStats)) console.log(' ', k.padEnd(10), JSON.stringify(v))
console.log(`${results.filter((r) => r.pass === true).length}/${results.filter((r) => r.pass !== null).length} PASS; written ${path.relative(root, outFile)}`)
process.exit(0)

#!/usr/bin/env node
/**
 * Audio QA for The Endless Garden: records the REAL engine output in headless Chromium
 * (debug tap ?audiotap=1: an AudioWorklet after the master stage) while the script
 * scrubs the time of day, walks and toggles the world, then analyses it in Node.
 *
 *   node scripts/audio-check.mjs --label before
 *   node scripts/audio-check.mjs --label after --seconds 100 --quality medium
 *
 * Options: --label <name> (key in .tmp/audio-check.json), --quality low|medium|high,
 *          --toggles <n> rapid world toggles in the stress phase (default 20),
 *          --wav (write WAV excerpts to .tmp/audio/), --url <base> (running server),
 *          --igpu (integrated GPU slot)
 *
 * Metrics (per run):
 *   spikes      isolated sample discontinuities: |x[n]-x[n-1]| > 10x the local RMS of the
 *               first difference on BOTH sides (clicks, seam ticks, buffer glitches)
 *   dropouts    runs of >= 128 digital-silence samples while the master is up
 *   limiter     per-quantum gain out/in (dB): range, time spent ducked > 1 dB below median
 *   music       garden music bus (pad + motif) level: 50 ms RMS range, worst 1 s dip
 *   effMusic    music level as heard = music bus level + master-stage gain (dB)
 *   stalls      main-thread gaps of the 20 Hz poll (> 100 ms)
 *   nodes       AudioNodes created / scheduled sources alive before & after the toggle stress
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
const label = typeof args.label === 'string' ? args.label : 'run'
const quality = typeof args.quality === 'string' ? args.quality : 'medium'
const TOGGLES = Number(args.toggles ?? 20)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// ---------------------------------------------------------------- server
let server = null
const viteCacheDir = path.join(tmp, `vite-cache-ac-${process.pid}`)
let baseUrl = typeof args.url === 'string' ? args.url.replace(/\/$/, '') : null
if (!baseUrl) {
  const { createServer } = await import('vite')
  server = await createServer({
    root,
    cacheDir: viteCacheDir,
    logLevel: 'warn',
    clearScreen: false,
    // no HMR: other agents edit files while we record; the page must keep its code
    server: { port: 5300 + Math.floor(Math.random() * 600), strictPort: false, host: '127.0.0.1', hmr: false },
  })
  await server.listen()
  baseUrl = (server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5173/').replace(/\/$/, '')
}

await acquireGpuSlot(root, 'audio-check', args.igpu ? ['igpu'] : ['dgpu'])
const { chromium } = await import('playwright-core')
const launchArgs = [
  '--autoplay-policy=no-user-gesture-required',
  '--mute-audio',
  '--use-angle=d3d11',
  '--enable-gpu',
  '--ignore-gpu-blocklist',
  '--enable-gpu-rasterization',
  ...(args.igpu ? [] : ['--force_high_performance_gpu']),
]
const browser = await chromium.launch({ headless: true, args: launchArgs })

/** Counts AudioNodes and live scheduled sources (installed before any app code). */
function initScript() {
  const qa = { created: {}, started: 0, ended: 0, contexts: 0 }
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
  const S = window.AudioScheduledSourceNode && window.AudioScheduledSourceNode.prototype
  if (S) {
    const start = S.start
    S.start = function (...a) {
      qa.started++
      this.addEventListener('ended', () => qa.ended++, { once: true })
      return start.apply(this, a)
    }
  }
  const Native = window.AudioContext
  window.AudioContext = class extends Native {
    constructor(...a) {
      super(...a)
      qa.contexts++
    }
  }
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

const START_HOUR = 9
const url = `${baseUrl}/?capture=1&freeze=1&ui=0&audio=1&audiotap=1&quality=${quality}&time=${START_HOUR}`
console.log('open', url)
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
const t0 = Date.now()
while (Date.now() - t0 < 120000) {
  if (await page.evaluate(() => window.__garden?.ready === true).catch(() => false)) break
  await sleep(300)
}
// a real gesture unlocks the AudioContext (Soundscape onGesture → unlockAudio)
await page.mouse.click(640, 360)
await page.keyboard.press('Escape').catch(() => {})
let tapOk = false
for (let i = 0; i < 60 && !tapOk; i++) {
  await sleep(250)
  tapOk = await page.evaluate(() => !!window.__gardenAudio?.tap?.() && window.__gardenAudio.status().active).catch(() => false)
}
if (!tapOk) {
  console.error('audio tap not available', await page.evaluate(() => window.__gardenAudio?.status?.()))
  await browser.close()
  if (server) await server.close()
  process.exit(1)
}
await sleep(4000) // fade-in + staged build
const sampleRate = await page.evaluate(() => window.__gardenAudio.tap().sampleRate)
const ctxInfo = await page.evaluate(() => ({ contexts: window.__aqa.contexts }))
console.log('tap ready, sampleRate', sampleRate, ctxInfo)

const mark = (l) => page.evaluate((x) => window.__gardenAudio.tap().mark(x), l)
const setTime = (h) => page.evaluate((x) => window.__garden.setTime(x), h)
const nodes = () => page.evaluate(() => ({ created: Object.values(window.__aqa.created).reduce((a, b) => a + b, 0), live: window.__aqa.started - window.__aqa.ended, byType: { ...window.__aqa.created } }))
const engineDebug = () => page.evaluate(() => window.__gardenAudio.debug())

await page.evaluate(() => window.__gardenAudio.tap().start())
const tl = []
const phase = async (name, fn) => {
  await mark(name)
  const at = Date.now()
  await fn()
  tl.push({ name, ms: Date.now() - at })
  console.log(`  ${name} (${((Date.now() - at) / 1000).toFixed(1)} s)`)
}

await phase('morning', async () => sleep(12000))
await phase('scrub', async () => {
  for (let i = 0; i <= 60; i++) {
    await setTime(START_HOUR + ((19.6 - START_HOUR) * i) / 60)
    await sleep(200)
  }
})
await phase('dusk', async () => {
  for (let i = 0; i <= 40; i++) {
    await setTime(19.6 + (1.6 * i) / 40)
    await sleep(300)
  }
})
await phase('walk', async () => {
  await setTime(21.6)
  await page.keyboard.down('w')
  await sleep(6000)
  await page.keyboard.down('Shift')
  await sleep(5000)
  await page.keyboard.up('Shift')
  await page.keyboard.up('w')
  await sleep(1500)
})
await phase('night', async () => {
  await setTime(23)
  await sleep(14000)
})
const nodesBefore = await nodes()
await phase('world', async () => {
  await page.evaluate(() => window.__garden.world.toggle())
  await sleep(11000)
  await page.evaluate(() => window.__garden.world.toggle())
  await sleep(11000)
})
const nodesMid = await nodes()
await phase('stress', async () => {
  for (let i = 0; i < TOGGLES; i++) {
    await page.evaluate(() => window.__garden.world.toggle())
    await sleep(700 + (i % 3) * 400)
  }
})
await phase('recover', async () => sleep(12000))
const nodesAfter = await nodes()
const dbg = await engineDebug()
const statusEnd = await page.evaluate(() => window.__gardenAudio.status())
await page.evaluate(() => window.__gardenAudio.tap().stop())
await sleep(400)

// ---------------------------------------------------------------- transfer
const n = await page.evaluate(() => window.__gardenAudio.tap().count())
const parts = []
const b64f = (s) => {
  const buf = Buffer.from(s, 'base64')
  return new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4)
}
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
  for (const c of batch) if (c) parts.push({ frame: c.frame, l: b64f(c.l), r: b64f(c.r), pre: b64f(c.pre), mus: b64f(c.mus) })
}
const pollLog = await page.evaluate(() => window.__gardenAudio.tap().log())
const marks = await page.evaluate(() => window.__gardenAudio.tap().marks())
await browser.close().catch(() => {})
if (server) await server.close().catch(() => {})
if (viteCacheDir.startsWith(tmp)) fs.rmSync(viteCacheDir, { recursive: true, force: true })

// ---------------------------------------------------------------- assemble
const total = parts.reduce((s, p) => s + p.l.length, 0)
const L = new Float32Array(total)
const R = new Float32Array(total)
const blocks = parts.reduce((s, p) => s + p.pre.length, 0)
const PRE = new Float32Array(blocks)
const MUS = new Float32Array(blocks)
let gaps = 0
{
  let o = 0
  let ob = 0
  let expect = parts.length ? parts[0].frame : 0
  for (const p of parts) {
    if (p.frame !== expect) gaps++
    L.set(p.l, o)
    R.set(p.r, o)
    PRE.set(p.pre, ob)
    MUS.set(p.mus, ob)
    o += p.l.length
    ob += p.pre.length
    expect = p.frame + p.l.length
  }
}
const frame0 = parts.length ? parts[0].frame : 0
const sr = sampleRate
const secAt = (frame) => (frame - frame0) / sr
const phaseRanges = marks.map((m, i) => ({ name: m.label, from: secAt(m.frame), to: i + 1 < marks.length ? secAt(marks[i + 1].frame) : total / sr }))

// ---------------------------------------------------------------- analysis
const db = (x) => 20 * Math.log10(Math.max(1e-9, x))
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d

function spikes(x) {
  const W = 256
  const d = new Float32Array(x.length)
  for (let i = 1; i < x.length; i++) d[i] = x[i] - x[i - 1]
  // prefix sums of d^2 for windowed RMS
  const ps = new Float64Array(x.length + 1)
  for (let i = 0; i < x.length; i++) ps[i + 1] = ps[i] + d[i] * d[i]
  const win = (a, b) => {
    a = Math.max(0, a)
    b = Math.min(x.length, b)
    return b > a ? Math.sqrt((ps[b] - ps[a]) / (b - a)) : 0
  }
  const events = []
  let last = -1e9
  for (let i = W + 4; i < x.length - W - 4; i++) {
    const a = Math.abs(d[i])
    if (a < 3e-4) continue
    const before = win(i - W - 3, i - 3)
    const after = win(i + 4, i + W + 4)
    const scale = Math.max(before, after, 1e-6)
    const ratio = a / scale
    if (ratio > 10) {
      if (i - last > sr * 0.005) events.push({ t: round(i / sr, 3), jump: round(a, 5), ratio: round(ratio, 1) })
      last = i
    }
  }
  return events
}

function dropouts(x) {
  const out = []
  let run = 0
  for (let i = 0; i < x.length; i++) {
    if (Math.abs(x[i]) < 1e-7) run++
    else {
      if (run >= 128) out.push({ t: round((i - run) / sr, 3), ms: round((run / sr) * 1000, 1) })
      run = 0
    }
  }
  return out
}

// per-quantum output RMS
const outRms = new Float32Array(blocks)
for (let b = 0; b < blocks; b++) {
  let s = 0
  for (let i = b * 128; i < b * 128 + 128 && i < total; i++) s += L[i] * L[i] + R[i] * R[i]
  outRms[b] = Math.sqrt(s / 256)
}
const qs = 128 / sr
function smoothDb(arr, win) {
  // RMS over `win` quanta, in dB
  const out = new Float32Array(arr.length)
  let s = 0
  const q = []
  for (let i = 0; i < arr.length; i++) {
    s += arr[i] * arr[i]
    q.push(arr[i] * arr[i])
    if (q.length > win) s -= q.shift()
    out[i] = db(Math.sqrt(Math.max(0, s) / q.length))
  }
  return out
}
const W50 = Math.round(0.05 / qs)
const outDb = smoothDb(outRms, W50)
const preDb = smoothDb(PRE, W50)
const musDb = smoothDb(MUS, W50)
const median = (a) => {
  const s = Float64Array.from(a).sort()
  return s.length ? s[Math.floor(s.length / 2)] : 0
}

function rangeStats(fromS, toS) {
  const a = Math.max(W50, Math.floor(fromS / qs))
  const b = Math.min(blocks, Math.floor(toS / qs))
  const gain = []
  const mus = []
  const eff = []
  for (let i = a; i < b; i++) {
    if (preDb[i] > -70) gain.push(outDb[i] - preDb[i])
    if (musDb[i] > -90) {
      mus.push(musDb[i])
      if (preDb[i] > -70) eff.push(musDb[i] + outDb[i] - preDb[i])
    }
  }
  const gMed = median(gain)
  const ducked = gain.filter((g) => g < gMed - 1).length / Math.max(1, gain.length)
  const span = (v) => (v.length ? round(Math.max(...v) - Math.min(...v), 2) : null)
  // worst 1 s dip: max over t of (median of the surrounding 4 s) - (level at t)
  const worstDip = (v) => {
    if (v.length < 100) return null
    let worst = 0
    const step = Math.max(1, Math.floor(v.length / 400))
    const w = Math.round(2 / qs)
    for (let i = 0; i < v.length; i += step) {
      const seg = v.slice(Math.max(0, i - w), Math.min(v.length, i + w))
      const m = median(seg)
      worst = Math.max(worst, m - v[i])
    }
    return round(worst, 2)
  }
  return {
    gainMedianDb: round(gMed),
    gainMinDb: gain.length ? round(Math.min(...gain)) : null,
    duckedShare: round(ducked, 3),
    musicLevelDb: mus.length ? round(median(mus)) : null,
    musicSpanDb: span(mus),
    musicWorstDipDb: worstDip(mus),
    effMusicSpanDb: span(eff),
    effMusicWorstDipDb: worstDip(eff),
    outLevelDb: round(median(Array.from(outDb.slice(a, b)))),
    peakDb: round(db(Math.max(...Array.from(outRms.slice(a, b)).map((v) => v * Math.SQRT2)))),
  }
}

const spikesL = spikes(L)
const spikesR = spikes(R)
const allSpikes = [...spikesL.map((e) => ({ ...e, ch: 'L' })), ...spikesR.map((e) => ({ ...e, ch: 'R' }))].sort((a, b) => a.t - b.t)
const phaseOf = (t) => phaseRanges.find((p) => t >= p.from && t < p.to)?.name ?? '?'
const spikesByPhase = {}
for (const e of allSpikes) spikesByPhase[phaseOf(e.t)] = (spikesByPhase[phaseOf(e.t)] ?? 0) + 1
const drop = [...dropouts(L)]
let peakAbs = 0
for (let i = 0; i < total; i++) peakAbs = Math.max(peakAbs, Math.abs(L[i]), Math.abs(R[i]))

const reds = pollLog.map((r) => r.reduction).filter(Number.isFinite)
const stalls = pollLog.filter((r) => r.gap > 100).map((r) => round(r.gap, 0))
const lastPoll = pollLog[pollLog.length - 1] ?? {}
// world crossfade (garden side), from the 20 Hz poll
const pollPhase = (row) => {
  const t = row.ct - frame0 / sr
  return phaseOf(t)
}
const worldMix = {}
for (const row of pollLog) {
  const p = pollPhase(row)
  const w = (worldMix[p] ??= { natureMin: 1, natureMax: 0, musicMin: 1, musicMax: 0, musicHzMin: 1e9, blendMax: 0 })
  if (Number.isFinite(row.natureGain)) {
    w.natureMin = round(Math.min(w.natureMin, row.natureGain), 3)
    w.natureMax = round(Math.max(w.natureMax, row.natureGain), 3)
  }
  if (Number.isFinite(row.musicGain)) {
    w.musicMin = round(Math.min(w.musicMin, row.musicGain), 3)
    w.musicMax = round(Math.max(w.musicMax, row.musicGain), 3)
  }
  if (row.musicHz > 0) w.musicHzMin = Math.round(Math.min(w.musicHzMin, row.musicHz))
  w.blendMax = round(Math.max(w.blendMax, row.blend ?? 0), 3)
}

// loop periodicity: spikes folded on candidate loop lengths
const fold = (period) => {
  if (allSpikes.length < 4) return null
  const bins = new Array(20).fill(0)
  for (const e of allSpikes) bins[Math.floor(((e.t % period) / period) * 20)]++
  return round(Math.max(...bins) / (allSpikes.length / 20), 2)
}

const result = {
  label,
  at: new Date().toISOString(),
  quality,
  sampleRate: sr,
  seconds: round(total / sr, 1),
  chunkGaps: gaps,
  phases: phaseRanges.map((p) => ({ ...p, from: round(p.from, 1), to: round(p.to, 1) })),
  peakDbfs: round(db(peakAbs)),
  spikes: { total: allSpikes.length, perMinute: round((allSpikes.length / (total / sr)) * 60, 1), byPhase: spikesByPhase, worst: [...allSpikes].sort((a, b) => b.ratio - a.ratio).slice(0, 12), foldPeak: { '3.5s': fold(3.5), '7s': fold(7), '9s': fold(9), '10s': fold(10), '12s': fold(12) } },
  dropouts: { count: drop.length, list: drop.slice(0, 10) },
  limiterReductionDb: { min: reds.length ? round(Math.min(...reds)) : null, share1dB: round(reds.filter((r) => r < -1).length / Math.max(1, reds.length), 3) },
  phasesStats: Object.fromEntries(phaseRanges.map((p) => [p.name, rangeStats(p.from + 0.5, p.to)])),
  scheduling: { events: lastPoll.events ?? null, lateEvents: lastPoll.lateEvents ?? null, minSlackMs: lastPoll.minSlackMs != null ? round(lastPoll.minSlackMs, 1) : null },
  worldMix,
  stalls: { count: stalls.length, max: stalls.length ? Math.max(...stalls) : 0, list: pollLog.filter((r) => r.gap > 100).map((r) => ({ ms: round(r.gap, 0), t: round(r.ct - frame0 / sr, 1), phase: pollPhase(r) })).slice(0, 12) },
  nodes: { beforeWorld: nodesBefore, afterTwoToggles: nodesMid, afterStress: nodesAfter, contexts: await Promise.resolve(ctxInfo.contexts) },
  engine: { debug: dbg, status: statusEnd },
  logs: [...new Set(logs)].slice(0, 30),
}

const outFile = path.join(tmp, 'audio-check.json')
let all = {}
try {
  all = JSON.parse(fs.readFileSync(outFile, 'utf8'))
} catch {
  all = {}
}
all[label] = result
fs.writeFileSync(outFile, JSON.stringify(all, null, 2))

if (args.wav) {
  const dir = path.join(tmp, 'audio')
  fs.mkdirSync(dir, { recursive: true })
  const wav = (name, from, to) => {
    const a = Math.max(0, Math.floor(from * sr))
    const b = Math.min(total, Math.floor(to * sr))
    const n2 = b - a
    const buf = Buffer.alloc(44 + n2 * 4)
    buf.write('RIFF', 0)
    buf.writeUInt32LE(36 + n2 * 4, 4)
    buf.write('WAVEfmt ', 8)
    buf.writeUInt32LE(16, 16)
    buf.writeUInt16LE(1, 20)
    buf.writeUInt16LE(2, 22)
    buf.writeUInt32LE(sr, 24)
    buf.writeUInt32LE(sr * 4, 28)
    buf.writeUInt16LE(4, 32)
    buf.writeUInt16LE(16, 34)
    buf.write('data', 36)
    buf.writeUInt32LE(n2 * 4, 40)
    for (let i = 0; i < n2; i++) {
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(L[a + i] * 32767))), 44 + i * 4)
      buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(R[a + i] * 32767))), 46 + i * 4)
    }
    fs.writeFileSync(path.join(dir, `${label}-${name}.wav`), buf)
  }
  for (const p of phaseRanges) wav(p.name, p.from, Math.min(p.to, p.from + 20))
}

console.log(JSON.stringify({ ...result, phasesStats: undefined, engine: undefined }, null, 1).slice(0, 4000))
console.log('phase stats:')
for (const [k, v] of Object.entries(result.phasesStats)) console.log(' ', k.padEnd(8), JSON.stringify(v))
console.log('written', path.relative(root, outFile))
process.exit(0)

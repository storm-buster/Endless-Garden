#!/usr/bin/env node
/**
 * End-to-end QA for the playable characters (Phase 3 "Celestial Wanderers").
 *
 * Opens the garden in capture mode in headless Chromium (own Vite server without file watcher,
 * discrete-GPU slot) and checks: no runtime errors; the character subsystem exists (both bundles,
 * triangle budget, aChSpread on every geometry, skeleton binding); the character is drawn in third
 * person (hiding its meshes changes the centre of the frame; first person differs and hides the body);
 * C switches character within ~2.5 s in the garden and in the Inverted World (gender flips, switching
 * ends, fades settle 0/1); H sword toggle; V view toggle; the world toggle transforms the character
 * (uChCorrupt -> 1 -> 0); 20 switches + 6 world toggles keep renderer resources and the JS heap flat
 * with no long frames; frame rate garden/inverted x third/first.
 * Keys that do not (yet) do their job are reported as FAIL and the action is then performed through
 * the store (dev-server module import), so the remaining checks still run.
 *
 * Prints PASS/FAIL lines, writes .tmp/character-check.json and tests/screenshots/p3/qa/check-*.png;
 * exits 1 when anything fails.
 *
 * Usage: node scripts/character-check.mjs [--quality high] [--time 17.5] [--url http://…] [--igpu]
 *        [--uncapped] [--fps-seconds 4] [--skip-stress] [--skip-fps]
 *        [--matrix] (also: screenshot matrix male/female x garden/inverted x idle/walk/sheathed)
 *        [--matrix-only]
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
const QUALITY = typeof args.quality === 'string' ? args.quality : 'high'
const HOUR = Number(args.time ?? 17.5)
const FPS_SECONDS = Number(args['fps-seconds'] ?? 4)
const TRI_BUDGET = { low: 30000, medium: 45000, high: 60000, ultra: 75000 }[QUALITY] ?? 60000
const shotsDir = path.join(root, 'tests', 'screenshots', 'p3', 'qa')
fs.mkdirSync(shotsDir, { recursive: true })

const results = []
const metrics = {}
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
    return r
  } catch (e) {
    record(name, false, `threw: ${String(e?.message ?? e).split('\n')[0].slice(0, 220)}`)
    return null
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const f = (n, d = 3) => (Number.isFinite(n) ? n.toFixed(d) : String(n))

// ---------------------------------------------------------------- server + browser
let server = null
const viteCacheDir = path.join(tmp, `vite-cache-cc-${process.pid}`)
let baseUrl = typeof args.url === 'string' ? args.url.replace(/\/$/, '') : null
if (!baseUrl) {
  const { createServer } = await import('vite')
  server = await createServer({
    root,
    cacheDir: viteCacheDir,
    logLevel: 'warn',
    clearScreen: false,
    // no watcher / HMR: other workstreams edit files while this runs; the page must not reload
    server: { port: 5300 + Math.floor(Math.random() * 600), strictPort: false, host: '127.0.0.1', watch: null, hmr: false },
  })
  await server.listen()
  baseUrl = (server.resolvedUrls?.local?.[0] ?? 'http://127.0.0.1:5173/').replace(/\/$/, '')
}
const slot = await acquireGpuSlot(root, 'character-check', args.igpu ? ['igpu'] : ['dgpu'])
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
    ...(args.uncapped ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : []),
  ],
})
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
const page = await context.newPage()
const cdp = await context.newCDPSession(page)
const errors = []
page.on('console', (msg) => {
  const text = msg.text()
  if (text.includes('THREE.Clock: This module has been deprecated')) return
  if (msg.type() === 'error') errors.push(`[console.error] ${text.slice(0, 300)}`)
})
page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message.slice(0, 300)}`))

async function waitFor(fn, arg, timeout = 15000, interval = 100) {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    const v = await page.evaluate(fn, arg).catch(() => undefined)
    if (v) return v
    await sleep(interval)
  }
  return false
}
const info = () => page.evaluate(() => window.__garden?.info ?? {})
const world = () => page.evaluate(() => window.__garden.world.state())
const shotPath = (name) => path.join(shotsDir, `${name}.png`)
async function shot(name) {
  const file = shotPath(name)
  const buf = await page.screenshot({ path: file })
  return { file: path.relative(root, file), b64: buf.toString('base64') }
}
async function gc() {
  try {
    await cdp.send('HeapProfiler.enable')
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.collectGarbage')
  } catch {
    await page.evaluate(() => window.gc?.())
  }
  await sleep(400)
}
const heap = () => page.evaluate(() => performance.memory?.usedJSHeapSize ?? 0)

/** in-page image diff of two PNG screenshots over a region (fractions of the frame) */
async function diffShots(a, b, region = { x0: 0.3, x1: 0.7, y0: 0.25, y1: 0.95 }) {
  return page.evaluate(
    async ({ a, b, region }) => {
      const load = async (s) => createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob())
      const [ia, ib] = await Promise.all([load(a), load(b)])
      const w = ia.width
      const h = ia.height
      const px = (img) => {
        const c = new OffscreenCanvas(w, h)
        const g = c.getContext('2d')
        g.drawImage(img, 0, 0)
        return g.getImageData(0, 0, w, h).data
      }
      const da = px(ia)
      const db = px(ib)
      const x0 = Math.floor(region.x0 * w)
      const x1 = Math.floor(region.x1 * w)
      const y0 = Math.floor(region.y0 * h)
      const y1 = Math.floor(region.y1 * h)
      let sum = 0
      let n = 0
      let changed = 0
      let bx0 = w
      let by0 = h
      let bx1 = -1
      let by1 = -1
      let full = 0
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4
          const d = Math.abs(da[i] - db[i]) + Math.abs(da[i + 1] - db[i + 1]) + Math.abs(da[i + 2] - db[i + 2])
          full += d
          if (x >= x0 && x < x1 && y >= y0 && y < y1) {
            sum += d
            n++
          }
          if (d > 60) {
            changed++
            if (x < bx0) bx0 = x
            if (x > bx1) bx1 = x
            if (y < by0) by0 = y
            if (y > by1) by1 = y
          }
        }
      }
      return {
        region: sum / Math.max(1, n) / 3,
        full: full / (w * h) / 3,
        changedPct: (100 * changed) / (w * h),
        bbox: bx1 >= 0 ? [bx0 / w, by0 / h, bx1 / w, by1 / h].map((v) => Math.round(v * 100) / 100) : null,
      }
    },
    { a: a.b64, b: b.b64, region },
  )
}

/**
 * in-page: pixels that change when the character is hidden (A vs H) but are stable between two
 * visible frames (A vs A2): the character's silhouette, without the wind-blown grass
 */
async function silhouetteShots(a, a2, h, region = { x0: 0.38, x1: 0.62, y0: 0.3, y1: 0.9 }) {
  return page.evaluate(
    async ({ a, a2, h, region }) => {
      const load = async (s) => createImageBitmap(await (await fetch(`data:image/png;base64,${s}`)).blob())
      const imgs = await Promise.all([load(a), load(a2), load(h)])
      const w = imgs[0].width
      const hh = imgs[0].height
      const px = (img) => {
        const c = new OffscreenCanvas(w, hh)
        const g = c.getContext('2d')
        g.drawImage(img, 0, 0)
        return g.getImageData(0, 0, w, hh).data
      }
      const [da, da2, dh] = imgs.map(px)
      const x0 = Math.floor(region.x0 * w)
      const x1 = Math.floor(region.x1 * w)
      const y0 = Math.floor(region.y0 * hh)
      const y1 = Math.floor(region.y1 * hh)
      let inN = 0
      let inHit = 0
      let outN = 0
      let outHit = 0
      let bx0 = w
      let by0 = hh
      let bx1 = -1
      let by1 = -1
      for (let y = 0; y < hh; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4
          const dH = Math.abs(da[i] - dh[i]) + Math.abs(da[i + 1] - dh[i + 1]) + Math.abs(da[i + 2] - dh[i + 2])
          const dN = Math.abs(da[i] - da2[i]) + Math.abs(da[i + 1] - da2[i + 1]) + Math.abs(da[i + 2] - da2[i + 2])
          const hit = dH > 60 && dN < 25
          const inside = x >= x0 && x < x1 && y >= y0 && y < y1
          if (inside) {
            inN++
            if (hit) inHit++
          } else {
            outN++
            if (hit) outHit++
          }
          if (hit && inside) {
            if (x < bx0) bx0 = x
            if (x > bx1) bx1 = x
            if (y < by0) by0 = y
            if (y > by1) by1 = y
          }
        }
      }
      return {
        inPct: (100 * inHit) / Math.max(1, inN),
        outPct: (100 * outHit) / Math.max(1, outN),
        bbox: bx1 >= 0 ? [bx0 / w, by0 / hh, bx1 / w, by1 / hh].map((v) => Math.round(v * 100) / 100) : null,
      }
    },
    { a: a.b64, a2: a2.b64, h: h.b64, region },
  )
}

/** character + uniform snapshot */
const snap = () =>
  page.evaluate(() => {
    const C = window.__character
    if (!C) return null
    const S = C.state
    const U = C.uniforms
    const B = C.bundles
    const st = window.__qaStore?.getState()
    return {
      gender: S.gender,
      switching: S.switching,
      switchT: S.switchT,
      corrupt: S.corrupt,
      visible: S.visible,
      view: S.view,
      swordInHand: S.swordInHand,
      swordT: S.swordT,
      initialized: S.initialized,
      fadeM: B.male?.instance.uChFade.value,
      fadeF: B.female?.instance.uChFade.value,
      modeM: B.male?.instance.uChFadeMode.value,
      modeF: B.female?.instance.uChFadeMode.value,
      rootM: B.male?.rig.root.visible,
      rootF: B.female?.rig.root.visible,
      uCorrupt: U.uChCorrupt.value,
      uSpread: U.uChSpread.value,
      uHair: U.uChHair.value,
      uArmor: U.uChArmor.value,
      uEyes: U.uChEyes.value,
      store: st ? { character: st.character, viewMode: st.viewMode, swordDrawn: st.swordDrawn, world: st.world, cameraMode: st.cameraMode, uiVisible: st.uiVisible } : null,
    }
  })

/** events since `cursor` (types + tags) */
const eventsSince = (cursor) =>
  page.evaluate((c) => {
    const out = []
    window.__character.events.read(c, (e) => out.push(e.tag ? `${e.type}:${e.tag}` : e.type))
    return out
  }, cursor)
const eventSeq = () => page.evaluate(() => window.__character?.events.seq ?? 0)

// which shortcut keys do their job (null = unknown yet)
const keyWorks = { character: null, sword: null, view: null }

/** performs an action by key (fallback: store), returns { via, side } */
async function act(action) {
  const r = await page.evaluate(({ action, known }) => window.__qaAct(action, known), { action, known: keyWorks[action] })
  if (keyWorks[action] === null && r.via !== 'none') keyWorks[action] = r.via === 'key'
  return r
}

async function waitWorldSettled(target, timeout = 14000) {
  return waitFor((t) => {
    const s = window.__garden.world.state()
    return s.from === t && !s.transitioning && s.direction === 0
  }, target, timeout, 100)
}

/** in-page: run one character switch (via key or store) and watch it per frame until settled */
async function switchAndWatch(timeout = 6000) {
  return page.evaluate(
    async ({ timeout, known }) => {
      const C = window.__character
      const S = C.state
      const B = C.bundles
      const from = S.gender
      const target = from === 'male' ? 'female' : 'male'
      const cursor = C.events.seq
      const req = await window.__qaAct('character', known)
      const tReq = performance.now()
      let last = tReq
      let maxFrame = 0
      let sawSwitching = false
      let sawMid = false
      let maxMode = 0
      let swapMs = null
      return await new Promise((resolve) => {
        const tick = (now) => {
          const el = now - tReq
          maxFrame = Math.max(maxFrame, now - last)
          last = now
          const fm = B.male.instance.uChFade.value
          const ff = B.female.instance.uChFade.value
          if (S.switching) sawSwitching = true
          if ((fm > 0.05 && fm < 0.95) || (ff > 0.05 && ff < 0.95)) sawMid = true
          maxMode = Math.max(maxMode, B.male.instance.uChFadeMode.value, B.female.instance.uChFadeMode.value)
          if (swapMs === null && S.gender === target) swapMs = el
          const ft = target === 'male' ? fm : ff
          const fo = target === 'male' ? ff : fm
          const done = S.gender === target && !S.switching && ft >= 0.999 && fo <= 0.001
          if (done || el > timeout) {
            const ev = []
            C.events.read(cursor, (e) => ev.push(e.type))
            resolve({ ok: done, ms: Math.round(el), swapMs: swapMs === null ? null : Math.round(swapMs), from, target, via: req.via, side: req.side, sawSwitching, sawMid, maxMode, maxFrame: Math.round(maxFrame), events: ev, end: { gender: S.gender, switching: S.switching, switchT: S.switchT, fm, ff } })
            return
          }
          requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
      })
    },
    { timeout, known: keyWorks.character },
  )
}

async function switchChecks(where) {
  const r = await switchAndWatch()
  if (keyWorks.character === null && r?.via) keyWorks.character = r.via === 'key'
  metrics[`switch-${where}`] = r
  record(`C switches the character (${where})`, r.via === 'key', `via ${r.via}${r.side?.length ? `, key side effects undone: ${r.side.join(',')}` : ''}`)
  record(`switch completes within 2.5 s (${where})`, r.ok && r.ms <= 2500, `${r.from} -> ${r.target}: ${r.ok ? `settled after ${r.ms} ms` : 'NOT settled'}, swap at ${r.swapMs} ms, end ${JSON.stringify(r.end)}`)
  record(`switch is a dissolve, not a pop (${where})`, r.sawSwitching && r.sawMid, `switching seen=${r.sawSwitching}, intermediate fade seen=${r.sawMid}`)
  record(`switch emits switchStart/Swap/End (${where})`, ['switchStart', 'switchSwap', 'switchEnd'].every((t) => r.events.includes(t)), r.events.join(',') || 'no events')
  record(`no hitch during the switch (${where})`, r.maxFrame < 250, `max frame ${r.maxFrame} ms`)
  return r
}

let exitCode = 0
try {
  if (!args['matrix-only']) {
    // ------------------------------------------------------------------ load
    section = 'load'
    const q = `capture=1&ui=0&audio=0&quality=${QUALITY}&time=${HOUR}&freeze=1`
    await page.goto(`${baseUrl}/?${q}`, { waitUntil: 'domcontentloaded', timeout: 120000 })
    const tLoad = Date.now()
    const ready = await waitFor(() => window.__garden?.ready === true, null, 240000, 250)
    record('scene ready', !!ready, `${Math.round((Date.now() - tLoad) / 1000)} s, systems ${JSON.stringify(await page.evaluate(() => window.__garden?.systems ?? null))}`)
    await page.evaluate(async () => {
      try {
        window.__qaStore = (await import('/src/stores/useGardenStore.ts')).useGardenStore
      } catch (e) {
        window.__qaStoreError = String(e)
      }
      window.__qaKey = (key, code) => {
        for (const type of ['keydown', 'keyup']) window.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true }))
      }
      const KEYS = { character: ['c', 'KeyC', 'character', 'toggleCharacter'], sword: ['h', 'KeyH', 'swordDrawn', 'toggleSword'], view: ['v', 'KeyV', 'viewMode', 'toggleView'] }
      window.__qaAct = async (action, known) => {
        const [key, code, field, toggle] = KEYS[action]
        const store = window.__qaStore
        const b = store?.getState()
        if (!store) {
          window.__qaKey(key, code)
          return { via: 'key?', side: [] }
        }
        if (known === false) {
          b[toggle]()
          return { via: 'store', side: [] }
        }
        window.__qaKey(key, code)
        const t0 = performance.now()
        while (performance.now() - t0 < 400) {
          if (store.getState()[field] !== b[field]) return { via: 'key', side: [] }
          await new Promise((r) => setTimeout(r, 16))
        }
        const st = store.getState()
        const side = []
        if (st.cameraMode !== b.cameraMode) (st.setCameraMode(b.cameraMode), side.push('cameraMode'))
        if (st.uiVisible !== b.uiVisible) (st.setUiVisible(b.uiVisible), side.push('uiVisible'))
        if (st.world !== b.world) (st.setWorld(b.world), side.push('world'))
        if (st.swordDrawn !== b.swordDrawn) (st.setSwordDrawn(b.swordDrawn), side.push('swordDrawn'))
        if (st.viewMode !== b.viewMode) (st.setViewMode(b.viewMode), side.push('viewMode'))
        if (st.character !== b.character) (st.setCharacter(b.character), side.push('character'))
        store.getState()[toggle]()
        return { via: 'store', side }
      }
      const F = (window.__qaFrames = { max: 0, long: 0, list: [], n: 0 })
      window.__qaFramesReset = () => {
        F.max = 0
        F.long = 0
        F.list = []
        F.n = 0
      }
      let last = performance.now()
      const loop = (now) => {
        const d = now - last
        last = now
        F.n++
        if (d > F.max) F.max = d
        if (d > 250) {
          F.long++
          if (F.list.length < 20) F.list.push(Math.round(d))
        }
        requestAnimationFrame(loop)
      }
      requestAnimationFrame(loop)
    })
    const storeOk = await page.evaluate(() => (window.__qaStore ? true : window.__qaStoreError ?? false))
    if (storeOk !== true) console.log('note: store handle unavailable, no fallbacks:', storeOk)

    // ------------------------------------------------------------------ subsystem
    section = 'subsystem'
    const sub = await page.evaluate(() => {
      const C = window.__character
      if (!C) return null
      const out = {}
      for (const g of ['male', 'female']) {
        const b = C.bundles?.[g]
        if (!b) {
          out[g] = null
          continue
        }
        let tris = 0
        let drawn = 0
        let meshes = 0
        let skinned = 0
        let badBind = 0
        const noSpread = []
        const fxNoSpread = []
        const parts = {}
        const listed = new Map()
        for (const p of b.parts) for (const o of p.objects) o.traverse((c) => listed.set(c, p.name))
        const shown = (o) => {
          for (let q = o; q && q !== b.rig.root; q = q.parent) if (!q.visible) return false
          return true
        }
        b.rig.root.traverse((o) => {
          if (!o.isMesh) return
          meshes++
          const geo = o.geometry
          const n = (geo.index ? geo.index.count : geo.attributes.position.count) / 3
          const t = Math.round(n * (o.isInstancedMesh ? o.count : 1))
          tris += t
          if (shown(o)) drawn += t
          const part = listed.get(o) ?? 'bone-parented'
          parts[part] = (parts[part] ?? 0) + t
          const fx = o.material?.type === 'ShaderMaterial' || o.material?.type === 'RawShaderMaterial'
          if (!geo.attributes.aChSpread) (fx ? fxNoSpread : noSpread).push(`${part}:${o.name || '(unnamed)'} under ${o.parent?.name || '?'} (${o.material?.type ?? '?'}, ${t} tris)`)
          if (o.isSkinnedMesh) {
            skinned++
            if (o.skeleton !== b.rig.skeleton) badBind++
          }
        })
        out[g] = {
          tris,
          drawn,
          meshes,
          skinned,
          badBind,
          noSpread: noSpread.slice(0, 12),
          noSpreadCount: noSpread.length,
          fxNoSpread: fxNoSpread.slice(0, 6),
          parts,
          partNames: b.parts.map((p) => p.name),
          bones: b.rig.list.length,
          skeletonBones: b.rig.skeleton?.bones.length ?? 0,
          chains: b.rig.chains.length,
        }
      }
      return out
    })
    metrics.subsystem = sub
    record('__character debug handle present', !!sub)
    for (const g of ['male', 'female']) {
      const s = sub?.[g]
      record(`${g} bundle exists`, !!s, s ? `parts ${s.partNames.join('/')}, ${s.meshes} meshes (${s.skinned} skinned), ${s.bones} bones, ${s.chains} chains` : 'missing')
      if (!s) continue
      record(`${g} has geometry`, s.tris > 0, `${s.tris} triangles in all meshes: ${JSON.stringify(s.parts)}`)
      record(`${g} within the ${QUALITY} triangle budget (${TRI_BUDGET})`, s.drawn > 0 && s.drawn <= TRI_BUDGET, `${s.drawn} triangles drawn (${s.tris} incl. hidden socket copies)`)
      record(`${g}: every character-material geometry has aChSpread`, s.meshes > 0 && s.noSpreadCount === 0, `${s.noSpreadCount ? `${s.noSpreadCount} without: ${s.noSpread.join(', ')}` : `${s.meshes} meshes`}${s.fxNoSpread.length ? `; FX meshes without it (own shader): ${s.fxNoSpread.join(', ')}` : ''}`)
      record(`${g}: skinned meshes bound to the rig skeleton (${s.skeletonBones} bones = rig list)`, s.skeletonBones === s.bones && s.badBind === 0, `bad binds ${s.badBind}`)
    }

    // ------------------------------------------------------------------ third person / view
    section = 'view'
    await sleep(1500)
    const s0 = await snap()
    record('starts as the male, third person, visible', s0?.gender === 'male' && s0?.view === 'third' && s0?.visible === true && s0?.rootM === true && s0?.rootF === false, JSON.stringify(s0 && { gender: s0.gender, view: s0.view, visible: s0.visible, rootM: s0.rootM, rootF: s0.rootF, fadeM: s0.fadeM, fadeF: s0.fadeF }))
    const third = await shot('check-third')
    await sleep(500)
    const third2 = await shot('check-third-b')
    const hiddenCount = await page.evaluate(() => {
      let n = 0
      for (const g of ['male', 'female']) {
        const b = window.__character?.bundles?.[g]
        b?.rig.root.traverse((o) => {
          if (o !== b.rig.root && (o.isMesh || o.isPoints || o.isLine || o.isSprite)) {
            o.userData.__qaVis = o.visible
            o.visible = false
            n++
          }
        })
      }
      return n
    })
    await sleep(300)
    const hidden = await shot('check-third-hidden')
    await page.evaluate(() => {
      for (const g of ['male', 'female']) {
        const b = window.__character?.bundles?.[g]
        b?.rig.root.traverse((o) => {
          if ('__qaVis' in o.userData) {
            o.visible = o.userData.__qaVis
            delete o.userData.__qaVis
          }
        })
      }
    })
    await check('character drawn in third person (hiding it changes the frame centre)', async () => {
      const base = await diffShots(third, third2)
      const d = await diffShots(third, hidden)
      const sil = await silhouetteShots(third, third2, hidden)
      metrics.visibility = { base, hidden: d, silhouette: sil, meshesHidden: hiddenCount }
      return { ok: sil.inPct > 4 && sil.inPct > sil.outPct * 3, detail: `silhouette px ${f(sil.inPct, 1)}% of the centre vs ${f(sil.outPct, 2)}% elsewhere, bbox ${JSON.stringify(sil.bbox)}; centre diff ${f(d.region, 2)} vs idle noise ${f(base.region, 2)} (${hiddenCount} meshes hidden; ${third.file})` }
    })
    const v1 = await act('view')
    record('V switches to first person', v1.via === 'key', `via ${v1.via}${v1.side?.length ? `, key side effects undone: ${v1.side.join(',')}` : ''}`)
    await sleep(1500)
    const s1 = await snap()
    const first = await shot('check-first')
    record('first person hides the body', s1?.view === 'first' && s1?.visible === false && !s1?.rootM && !s1?.rootF, JSON.stringify(s1 && { view: s1.view, visible: s1.visible, rootM: s1.rootM, rootF: s1.rootF, store: s1.store?.viewMode }))
    await check('third-person frame centre differs from first person', async () => {
      const d = await diffShots(third, first)
      metrics.firstVsThird = d
      return { ok: d.region > 3, detail: `centre diff ${f(d.region, 2)} (${first.file})` }
    })
    await act('view')
    const back = await waitFor(() => window.__character?.state.view === 'third' && window.__character?.state.visible, null, 3000)
    record('V returns to third person (body visible)', !!back, JSON.stringify(await snap().then((s) => s && { view: s.view, visible: s.visible, store: s.store?.viewMode })))
    await sleep(800)

    // ------------------------------------------------------------------ switch in the garden
    section = 'switch-garden'
    await switchChecks('garden')
    await sleep(600)
    await shot('check-garden-after-switch')

    // ------------------------------------------------------------------ sword
    section = 'sword'
    {
      const c0 = await eventSeq()
      const a = await act('sword')
      record('H toggles the sword', a.via === 'key', `via ${a.via}${a.side?.length ? `, key side effects undone: ${a.side.join(',')}` : ''}`)
      const t0 = Date.now()
      const sheathed = await waitFor(() => {
        const S = window.__character.state
        return !S.swordInHand && S.swordT <= 0.01
      }, null, 4000, 50)
      const ms = Date.now() - t0
      const ss = await snap()
      record('sword sheathes (swordInHand false, swordT 0)', !!sheathed, `${sheathed ? `${ms} ms` : 'not sheathed'}: inHand=${ss?.swordInHand} swordT=${f(ss?.swordT)} store.swordDrawn=${ss?.store?.swordDrawn}`)
      await sleep(400)
      await shot('check-sword-sheathed')
      await act('sword')
      const t1 = Date.now()
      const drawn = await waitFor(() => {
        const S = window.__character.state
        return S.swordInHand && S.swordT >= 0.99
      }, null, 4000, 50)
      const ms1 = Date.now() - t1
      const ev = await eventsSince(c0)
      const sd = await snap()
      record('sword draws again (swordInHand true, swordT 1)', !!drawn, `${drawn ? `${ms1} ms` : 'not drawn'}: inHand=${sd?.swordInHand} swordT=${f(sd?.swordT)}`)
      record('sword events (swordSheathe, swordDraw, swordSocket)', ['swordSheathe', 'swordDraw'].every((t) => ev.includes(t)) && ev.some((e) => e.startsWith('swordSocket')), ev.filter((e) => e.startsWith('sword')).join(',') || 'none')
    }

    // ------------------------------------------------------------------ world -> inverted
    section = 'world'
    {
      await page.evaluate(() => window.__qaFramesReset())
      const p0 = (await info()).programs
      const t0 = Date.now()
      await page.evaluate(() => window.__qaKey('i', 'KeyI'))
      await sleep(250)
      let w = await world()
      if (!(w.target === 'inverted' || w.transitioning)) {
        record('I toggles the world', false, JSON.stringify(w))
        await page.evaluate(() => window.__garden.world.toggle())
      }
      const settled = await waitWorldSettled('inverted', 14000)
      const ok = await waitFor(() => window.__character.uniforms.uChCorrupt.value >= 0.98, null, 5000, 100)
      const s = await snap()
      const fr = await page.evaluate(() => ({ ...window.__qaFrames }))
      metrics.toInverted = { ms: Date.now() - t0, snap: s, frames: fr }
      record('world toggle settles in the Inverted World', !!settled, `${Date.now() - t0} ms`)
      record('character transforms: uChCorrupt -> 1', !!ok && s.uCorrupt >= 0.98, `uChCorrupt ${f(s.uCorrupt)} uChSpread ${f(s.uSpread, 2)} hair ${f(s.uHair)} armor ${f(s.uArmor)} eyes ${f(s.uEyes)} state.corrupt ${f(s.corrupt)}`)
      record('corruption front covers the body (uChSpread >= 2.7)', s.uSpread >= 2.7, `uChSpread ${f(s.uSpread, 2)}`)
      record('no long frames during the transformation', fr.long === 0, `max frame ${Math.round(fr.max)} ms, >250 ms: ${fr.long} ${JSON.stringify(fr.list)}`)
      const p1 = (await info()).programs
      record('no shader programs compiled by the first inversion', p1 <= p0, `programs ${p0} -> ${p1}`)
      await sleep(800)
      await shot('check-inverted-third')
      w = await world()
    }

    // ------------------------------------------------------------------ switch in the inverted world
    section = 'switch-inverted'
    {
      const r = await switchChecks('inverted')
      record('inverted switch uses the shadow dissolve (uChFadeMode ~1)', r.maxMode >= 0.9, `max uChFadeMode ${f(r.maxMode)}`)
      const s = await snap()
      record('new character is fallen too after the switch (uChCorrupt stays 1)', s.uCorrupt >= 0.98, `uChCorrupt ${f(s.uCorrupt)}`)
      await sleep(600)
      await shot('check-inverted-after-switch')
    }

    // ------------------------------------------------------------------ world -> garden
    section = 'world-back'
    {
      const t0 = Date.now()
      await page.evaluate(() => window.__garden.world.toggle())
      const settled = await waitWorldSettled('garden', 14000)
      const ok = await waitFor(() => window.__character.uniforms.uChCorrupt.value <= 0.02, null, 5000, 100)
      const s = await snap()
      record('back in the garden the character is celestial again (uChCorrupt -> 0)', !!settled && !!ok, `${Date.now() - t0} ms, uChCorrupt ${f(s.uCorrupt)} uChSpread ${f(s.uSpread, 2)} state.corrupt ${f(s.corrupt)}`)
      record('corruption front retreats (uChSpread <= -1.1)', s.uSpread <= -1.1, `uChSpread ${f(s.uSpread, 2)}`)
    }

    // ------------------------------------------------------------------ stress
    if (!args['skip-stress']) {
      section = 'stress'
      await sleep(1500)
      await gc()
      const i0 = await info()
      const h0 = await heap()
      const g0 = (await snap()).gender
      await page.evaluate(() => window.__qaFramesReset())
      for (let k = 0; k < 20; k++) {
        await act('character')
        await sleep(220 + ((k * 397) % 1300))
      }
      for (let k = 0; k < 6; k++) {
        await page.evaluate(() => window.__garden.world.toggle())
        await sleep(600 + ((k * 911) % 2600))
      }
      const settledW = await waitWorldSettled('garden', 16000)
      const settledC = await waitFor(
        (g) => {
          const C = window.__character
          const S = C.state
          const fm = C.bundles.male.instance.uChFade.value
          const ff = C.bundles.female.instance.uChFade.value
          return S.gender === g && !S.switching && (g === 'male' ? fm >= 0.999 && ff <= 0.001 : ff >= 0.999 && fm <= 0.001)
        },
        g0,
        8000,
        100,
      )
      const fr = await page.evaluate(() => ({ ...window.__qaFrames }))
      await sleep(2500)
      await gc()
      const i1 = await info()
      const h1 = await heap()
      const s = await snap()
      metrics.stress = { before: { info: i0, heap: h0 }, after: { info: i1, heap: h1 }, frames: fr, end: s }
      record('20 switches + 6 world toggles end consistent', !!settledW && !!settledC && s.store?.character === s.gender, `world settled=${!!settledW}, gender ${s.gender} (store ${s.store?.character}, start ${g0}), switching=${s.switching}, fades ${f(s.fadeM)}/${f(s.fadeF)}, uChCorrupt ${f(s.uCorrupt)}`)
      record('stress: no new shader programs', i1.programs <= i0.programs, `programs ${i0.programs} -> ${i1.programs}`)
      record('stress: no geometry/texture leaks', i1.geometries <= i0.geometries + 2 && i1.textures <= i0.textures + 2, `geometries ${i0.geometries} -> ${i1.geometries}, textures ${i0.textures} -> ${i1.textures}`)
      record('stress: JS heap flat', h0 === 0 || h1 < h0 * 1.15 + 6e6, `heap ${f(h0 / 1e6, 1)} -> ${f(h1 / 1e6, 1)} MB`)
      record('stress: no frames > 250 ms', fr.long === 0, `max frame ${Math.round(fr.max)} ms over ${fr.n} frames, long: ${JSON.stringify(fr.list)}`)
    }

    // ------------------------------------------------------------------ fps
    if (!args['skip-fps']) {
      section = 'fps'
      const measure = async (label) => {
        await page.evaluate(() => window.__qaFramesReset())
        const f0 = await page.evaluate(() => window.__garden.frame)
        const t0 = Date.now()
        const times = await page.evaluate(
          (ms) =>
            new Promise((resolve) => {
              const out = []
              let last = performance.now()
              const end = last + ms
              const tick = (now) => {
                out.push(now - last)
                last = now
                if (now < end) requestAnimationFrame(tick)
                else resolve(out)
              }
              requestAnimationFrame(tick)
            }),
          FPS_SECONDS * 1000,
        )
        const f1 = await page.evaluate(() => window.__garden.frame)
        const secs = (Date.now() - t0) / 1000
        const sorted = [...times].sort((a, b) => a - b)
        const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
        const i = await info()
        const m = { fps: Math.round(((f1 - f0) / secs) * 10) / 10, p50: Math.round(pct(0.5) * 10) / 10, p95: Math.round(pct(0.95) * 10) / 10, max: Math.round(sorted[sorted.length - 1]), calls: i.calls, triangles: i.triangles, appFps: i.fps, dpr: i.dpr }
        metrics.fps = metrics.fps ?? {}
        metrics.fps[label] = m
        record(`fps ${label}`, m.fps > 20, `${m.fps} fps, frame p50 ${m.p50} p95 ${m.p95} max ${m.max} ms, ${m.calls} calls, ${m.triangles} tris, dpr ${m.dpr}`)
      }
      const setView = async (mode) => {
        const cur = await page.evaluate(() => window.__character.state.view)
        if (cur !== mode) await act('view')
        await waitFor((m) => window.__character.state.view === m, mode, 3000)
        await sleep(1500)
      }
      await setView('third')
      await measure('garden/third')
      await setView('first')
      await measure('garden/first')
      await page.evaluate(() => window.__garden.world.toggle())
      await waitWorldSettled('inverted', 14000)
      await sleep(1500)
      await measure('inverted/first')
      await setView('third')
      await measure('inverted/third')
      await shot('check-fps-inverted-third')
      await page.evaluate(() => window.__garden.world.toggle())
      await waitWorldSettled('garden', 14000)
    }

    section = 'errors'
    record('no runtime errors in the console', errors.length === 0, errors.slice(0, 6).join(' | '))
  }

  // ------------------------------------------------------------------ screenshot matrix
  if (args.matrix || args['matrix-only']) {
    section = 'matrix'
    const cams = [
      ['front', '25,6,3.0,1.0'],
      ['back', '200,10,3.4,1.1'],
    ]
    const poses = [
      ['idle', 'charpose=idle'],
      ['walk', 'charpose=walk:0.3'],
      ['sheathed', 'sword=sheathed&charpose=idle'],
    ]
    metrics.matrix = []
    for (const w of ['garden', 'inverted']) {
      for (const g of ['male', 'female']) {
        for (const [pn, pq] of poses) {
          // 'controls' is required: without the player controller nobody puts the character on the terrain
          const only = args['matrix-full'] ? '' : '&only=controls,atmosphere,terrain,character'
          const url = `${baseUrl}/?capture=1&ui=0&audio=0&quality=${QUALITY}&time=${HOUR}&freeze=1&char=${g}&world=${w}&${pq}&charcam=${cams[0][1]}${only}`
          const t0 = Date.now()
          await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 120000 })
          const ready = await waitFor(() => window.__garden?.ready === true, null, 180000, 250)
          await page.evaluate(async () => {
            try {
              window.__qaStartup = (await import('/src/config/startup.ts')).startup
            } catch {
              window.__qaStartup = null
            }
          })
          for (const [cn, cq] of cams) {
            const ok = await page.evaluate((cq) => {
              const s = window.__qaStartup
              if (!s?.charCam) return false
              const v = cq.split(',').map(Number)
              Object.assign(s.charCam, { yawDeg: v[0], pitchDeg: v[1], dist: v[2], height: v[3] })
              return true
            }, cq)
            if (!ok && cn !== cams[0][0]) continue
            await sleep(1200)
            const name = `m-${g}-${w}-${pn}-${cn}`
            await page.screenshot({ path: shotPath(name) })
            metrics.matrix.push({ name, ready: !!ready, ms: Date.now() - t0, gender: (await snap())?.gender })
            console.log(`saved tests/screenshots/p3/qa/${name}.png (${Date.now() - t0} ms)`)
          }
        }
      }
    }
    record('matrix captured', metrics.matrix.length > 0, `${metrics.matrix.length} shots`)
    record('no runtime errors (incl. matrix)', errors.length === 0, errors.slice(0, 6).join(' | '))
  }
} catch (e) {
  console.error('character-check failed:', e)
  record('script completed', false, String(e?.message ?? e).split('\n')[0].slice(0, 200))
  exitCode = 1
} finally {
  const failed = results.filter((r) => !r.ok)
  if (failed.length) exitCode = 1
  fs.writeFileSync(path.join(tmp, 'character-check.json'), JSON.stringify({ at: new Date().toISOString(), quality: QUALITY, hour: HOUR, gpu: slot.pool, keyWorks, passed: results.length - failed.length, total: results.length, results, metrics, errors }, null, 2))
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
  await browser.close().catch(() => {})
  if (server) await server.close().catch(() => {})
  slot.release?.()
  fs.rmSync(viteCacheDir, { recursive: true, force: true })
}
process.exit(exitCode)

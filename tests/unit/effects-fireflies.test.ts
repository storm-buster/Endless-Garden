import { describe, expect, it } from 'vitest'
import { Color, Vector3, Vector4 } from 'three'
import fs from 'node:fs'
import path from 'node:path'
import {
  FF,
  FF_RING_MAX,
  activeCount,
  createFireflyData,
  createFireflyWorld,
  createSample,
  effectiveActivity,
  evaluateFirefly,
  ffBrightness,
  ffCluster,
  ffHome,
  ffInvFlash,
  ffInvGlow,
  ffInvIsEye,
  ffInvTraits,
  ffInvVanish,
  ffOwnFlash,
  ffPosition,
  ffPulse,
  ffWorld,
  fireflyDefines,
  type FireflyWorld,
} from '../../src/systems/effects/fireflyModel'
import { FireflyLightPicker, NOISE_MAX, NOISE_SLOPE } from '../../src/systems/effects/fireflyLights'
import { fastNoise2 } from '../../src/systems/effects/fastNoise'
import { noise2 } from '../../src/systems/terrain/noise'
import { terrainHeight } from '../../src/systems/terrain/heightField'
import { mulberry32 } from '../../src/utils/math'

const PALETTE = [new Color(0.66, 1, 0.12), new Color(0.89, 0.76, 0.2), new Color(1, 0.52, 0.09)] as const
const root = path.resolve(import.meta.dirname, '../..')

describe('fast noise twin', () => {
  it('is bit-identical to noise2', () => {
    const rand = mulberry32(5)
    let mismatches = 0
    for (let i = 0; i < 200000; i++) {
      const x = (rand() - 0.5) * 20000
      const y = (rand() - 0.5) * 20000
      if (fastNoise2(x, y) !== noise2(x, y)) mismatches++
    }
    expect(mismatches).toBe(0)
  })

  it('respects the value and slope bounds the light picker relies on', () => {
    const rand = mulberry32(11)
    let maxAbs = 0
    let maxSlope = 0
    const e = 1e-4
    for (let i = 0; i < 200000; i++) {
      const x = (rand() - 0.5) * 4000
      const y = (rand() - 0.5) * 4000
      const v = noise2(x, y)
      maxAbs = Math.max(maxAbs, Math.abs(v))
      maxSlope = Math.max(maxSlope, Math.abs(noise2(x + e, y) - v) / e)
    }
    expect(maxAbs).toBeLessThan(NOISE_MAX)
    expect(maxSlope).toBeLessThan(NOISE_SLOPE)
  })
})

describe('firefly data', () => {
  const data = createFireflyData(6000)

  it('is deterministic and sorted by emergence threshold', () => {
    const again = createFireflyData(6000)
    expect(Array.from(again.a.slice(0, 64))).toEqual(Array.from(data.a.slice(0, 64)))
    let sorted = true
    for (let i = 1; i < data.count; i++) if (data.d[i * 4 + 2] < data.d[(i - 1) * 4 + 2]) sorted = false
    expect(sorted).toBe(true)
    expect(data.d[(data.count - 1) * 4 + 2]).toBeLessThan(FF.thresholdMax)
  })

  it('has a near layer of light candidates', () => {
    const share = data.near.length / data.count
    expect(share).toBeGreaterThan(FF.nearFraction - 0.03)
    expect(share).toBeLessThan(FF.nearFraction + 0.03)
    expect(Array.from(data.near).every((i) => data.a[i * 4 + 2] === FF.nearTile)).toBe(true)
  })

  it('hovers mostly among the flowers, a few higher, rare risers', () => {
    let low = 0
    let risers = 0
    for (let i = 0; i < data.count; i++) {
      const h = data.a[i * 4 + 3]
      if (h >= 0.25 && h <= 1.6) low++
      if (data.b[i * 4 + 3] > 0) risers++
    }
    expect(low / data.count).toBeGreaterThan(0.7)
    expect(risers / data.count).toBeGreaterThan(0.02)
    expect(risers / data.count).toBeLessThan(0.1)
  })

  it('draws no instance by day and all of them at full night', () => {
    expect(activeCount(data, 0)).toBe(0)
    expect(activeCount(data, 1)).toBe(data.count)
    let monotonic = true
    let prev = 0
    for (let a = 0; a <= 1; a += 0.01) {
      const n = activeCount(data, a)
      if (n < prev) monotonic = false
      prev = n
    }
    expect(monotonic).toBe(true)
  })
})

describe('firefly model', () => {
  const data = createFireflyData(3000)
  const s = createSample()

  it('pulses are smooth bumps that vanish outside [0, 1]', () => {
    expect(ffPulse(-0.1)).toBe(0)
    expect(ffPulse(0)).toBe(0)
    expect(ffPulse(1)).toBe(0)
    expect(ffPulse(1.2)).toBe(0)
    expect(ffPulse(0.28)).toBeCloseTo(1, 6)
  })

  it('flashes stay in [0, 1.75] and are continuous in time (no pops)', () => {
    let worst = 0
    let lo = Infinity
    let hi = -Infinity
    for (let i = 0; i < 300; i++) {
      let prev = ffOwnFlash(data, i, 1000)
      for (let k = 1; k < 12000; k++) {
        const f = ffOwnFlash(data, i, 1000 + k / 1200)
        lo = Math.min(lo, f)
        hi = Math.max(hi, f)
        worst = Math.max(worst, Math.abs(f - prev))
        prev = f
      }
    }
    expect(lo).toBeGreaterThanOrEqual(0)
    expect(hi).toBeLessThanOrEqual(1.75)
    // a discontinuity would jump by ~0.7 whatever the step; smooth ramps scale with dt
    expect(worst).toBeLessThan(0.05)
  })

  it('gives every particle its own rhythm (not synchronised)', () => {
    let lit = 0
    for (let i = 0; i < 500; i++) if (ffOwnFlash(data, i, 1234.5) > 0.3) lit++
    expect(lit).toBeGreaterThan(10)
    expect(lit).toBeLessThan(250)
  })

  it('wraps around the camera and only jumps where it is invisible', () => {
    let worstFadeAtJump = 0
    let outside = 0
    for (let i = 0; i < 60; i++) {
      const L = data.a[i * 4 + 2]
      let prevX = Number.NaN
      let prevFade = 0
      for (let k = 0; k < 15000; k++) {
        const camX = k * 0.01
        ffHome(data, i, camX, 12, s)
        if (Math.abs(s.homeX - camX) > L / 2 + 1e-6) outside++
        if (!Number.isNaN(prevX) && Math.abs(s.homeX - prevX) > 1e-6) {
          worstFadeAtJump = Math.max(worstFadeAtJump, prevFade, s.fade)
        }
        prevX = s.homeX
        prevFade = s.fade
      }
    }
    expect(outside).toBe(0)
    expect(worstFadeAtJump).toBeLessThan(1e-4)
  })

  it('flies smoothly at firefly speeds and stays above the ground', () => {
    let maxSpeed = 0
    let minClearance = Infinity
    for (let i = 0; i < 200; i++) {
      let px = 0
      let py = 0
      let pz = 0
      for (let k = 0; k < 240; k++) {
        evaluateFirefly(data, i, 500 + k / 60, 1, 3, 4, s)
        if (s.brightness > 0) minClearance = Math.min(minClearance, s.y - terrainHeight(s.x, s.z))
        if (k > 0) maxSpeed = Math.max(maxSpeed, Math.hypot(s.x - px, s.y - py, s.z - pz) * 60)
        px = s.x
        py = s.y
        pz = s.z
      }
    }
    expect(minClearance).toBeGreaterThanOrEqual(0.12 - 1e-6)
    expect(maxSpeed).toBeLessThan(4) // m/s — gentle wandering, never darting
  })
})

describe('firefly light picker', () => {
  function run(count: number, lights: number, frames: number, dt = 1 / 60) {
    const data = createFireflyData(count)
    const picker = new FireflyLightPicker(data, { lights })
    const out = Array.from({ length: 8 }, () => new Vector4())
    const color = new Color()
    const cam = new Vector3()
    const fwd = new Vector3()
    const sums: number[] = []
    let negative = 0
    let total = 0
    for (let f = -60; f < frames; f++) {
      const t = 200 + f * dt
      // walking at 1.2 m/s while slowly turning
      const x = f * dt * 1.2
      cam.set(x, terrainHeight(x, f * dt * 0.6) + 1.55, f * dt * 0.6)
      const yaw = f * dt * 0.12
      fwd.set(-Math.cos(yaw), -0.05, -Math.sin(yaw)).normalize()
      const t0 = performance.now()
      picker.update(t, 1, cam, fwd, out, color, PALETTE)
      if (f < 0) continue // warm-up
      total += performance.now() - t0
      let sum = 0
      for (const l of out) {
        if (l.w < 0) negative++
        sum += l.w
      }
      sums.push(sum)
    }
    return { picker, out, color, avg: total / frames, sums, negative }
  }

  it('fills at most K slots and clears the rest', () => {
    const { out, picker, negative } = run(9000, 6, 30)
    expect(negative).toBe(0)
    expect(picker.active).toBeGreaterThan(0)
    expect(picker.active).toBeLessThanOrEqual(6)
    for (let i = 6; i < 8; i++) expect(out[i].w).toBe(0)
  })

  it('places lights on fireflies the shader draws (exact twin)', () => {
    const { picker, out } = run(9000, 6, 30)
    const data = picker.data
    const s = createSample()
    const cam = new Vector3()
    const f = 29
    const dt = 1 / 60
    const x = f * dt * 1.2
    cam.set(x, terrainHeight(x, f * dt * 0.6) + 1.55, f * dt * 0.6)
    for (let slot = 0; slot < picker.k; slot++) {
      const i = picker.selected[slot]
      if (i < 0) continue
      evaluateFirefly(data, i, 200 + f * dt, 1, cam.x, cam.z, s)
      expect(Math.hypot(s.x - out[slot].x, s.y - out[slot].y, s.z - out[slot].z)).toBeLessThan(1e-6)
      expect(s.brightness).toBeGreaterThan(0)
    }
  })

  it('prunes exactly: same lights as scoring every candidate', () => {
    // walk, stand still, turn and teleport (stale bounds, wrap-tile changes) at 60 and 25 fps
    const data = createFireflyData(9000)
    for (const [lights, dt] of [
      [6, 1 / 60],
      [8, 1 / 25],
    ] as const) {
      const pruned = new FireflyLightPicker(data, { lights })
      const reference = new FireflyLightPicker(data, { lights, exhaustive: true })
      const outP = Array.from({ length: 8 }, () => new Vector4())
      const outR = Array.from({ length: 8 }, () => new Vector4())
      const cam = new Vector3()
      const fwd = new Vector3()
      let lit = 0
      let pruning = 0
      let violations = 0
      for (let f = 0; f < 200; f++) {
        const jump = Math.floor(f / 50) * 37.5
        const walk = f % 100 < 50 ? (f % 50) * dt * 1.4 : 0
        const x = jump + walk
        const z = jump * 0.6 + 3
        cam.set(x, terrainHeight(x, z) + 1.55, z)
        const yaw = f * dt * 0.5
        fwd.set(-Math.cos(yaw), -0.08, -Math.sin(yaw)).normalize()
        const t = 300 + f * dt
        pruned.update(t, 1, cam, fwd, outP, new Color(), PALETTE)
        reference.update(t, 1, cam, fwd, outR, new Color(), PALETTE)
        // the bounds really are upper bounds of every exact score (checked for all candidates)
        violations += reference.boundViolations
        for (let slot = 0; slot < lights; slot++) expect(pruned.selected[slot]).toBe(reference.selected[slot])
        for (let slot = 0; slot < 8; slot++) {
          expect(Math.abs(outP[slot].w - outR[slot].w)).toBeLessThan(1e-9)
          if (outR[slot].w > 0) {
            lit++
            expect(Math.hypot(outP[slot].x - outR[slot].x, outP[slot].y - outR[slot].y, outP[slot].z - outR[slot].z)).toBeLessThan(1e-9)
          }
        }
        pruning += reference.evaluated - pruned.evaluated
      }
      expect(violations).toBe(0)
      expect(lit).toBeGreaterThan(200) // lights were on most of the time
      expect(pruning).toBeGreaterThan(0) // and the bounds did skip work
    }
  })

  it('is continuous: fireflies enter and leave the selection at zero intensity', () => {
    // walk + turn for 5 s at 1200 Hz; whenever the selected set changes, the firefly that
    // left (or arrived) must have been (or be) at ~zero intensity — no popping on flowers
    const data = createFireflyData(9000)
    const picker = new FireflyLightPicker(data, { lights: 6 })
    const out = Array.from({ length: 8 }, () => new Vector4())
    const cam = new Vector3()
    const fwd = new Vector3()
    const dt = 1 / 1200
    let prev = new Map<number, number>()
    let switches = 0
    let worstSwitch = 0
    let meanW = 0
    const steps = 6000
    for (let f = 0; f < steps; f++) {
      const x = f * dt * 1.2
      cam.set(x, terrainHeight(x, f * dt * 0.6) + 1.55, f * dt * 0.6)
      const yaw = f * dt * 0.4
      fwd.set(-Math.cos(yaw), -0.05, -Math.sin(yaw)).normalize()
      picker.update(400 + f * dt, 1, cam, fwd, out, new Color(), PALETTE)
      const cur = new Map<number, number>()
      for (let slot = 0; slot < picker.k; slot++) {
        const i = picker.selected[slot]
        if (i >= 0) cur.set(i, out[slot].w)
        meanW += out[slot].w / steps
      }
      if (f > 0) {
        for (const [i, w] of prev) if (!cur.has(i)) {
          switches++
          worstSwitch = Math.max(worstSwitch, w)
        }
        for (const [i, w] of cur) if (!prev.has(i)) worstSwitch = Math.max(worstSwitch, w)
      }
      prev = cur
    }
    expect(meanW).toBeGreaterThan(0.05)
    expect(switches).toBeGreaterThan(5) // the selection does change while walking/turning
    expect(worstSwitch).toBeLessThan(0.02 * picker.gain)
  })

  it('is cheap enough to run every frame', () => {
    // vitest adds call overhead to every cross-module call; the plain node cost is lower
    // (≈0.03–0.08 ms back to back, ≈0.2 ms when the CPU idles between frames)
    for (const [count, lights] of [
      [9000, 6],
      [15000, 8],
    ] as const) {
      const r = run(count, lights, 600)
      console.log(`[fx] picker ${count}/${lights}: avg ${r.avg.toFixed(3)} ms, evaluated ${r.picker.evaluated}`)
      expect(r.avg).toBeLessThan(1.0)
    }
  })

  it('switches off by day and with zero light slots', () => {
    const data = createFireflyData(2000)
    const out = Array.from({ length: 8 }, () => new Vector4(1, 1, 1, 1))
    const p0 = new FireflyLightPicker(data, { lights: 0 })
    p0.update(10, 1, new Vector3(), new Vector3(0, 0, -1), out, new Color(), PALETTE)
    expect(out.every((l) => l.w === 0)).toBe(true)
    const p1 = new FireflyLightPicker(data, { lights: 4 })
    out.forEach((l) => l.set(1, 1, 1, 1))
    p1.update(10, 0, new Vector3(), new Vector3(0, 0, -1), out, new Color(), PALETTE)
    expect(out.every((l) => l.w === 0)).toBe(true)
  })
})

describe('Inverted World fireflies', () => {
  const data = createFireflyData(9000)
  const s = createSample()
  function setWorld(b: number) {
    Object.assign(ffWorld, createFireflyWorld(), { outer: b, inner: b })
  }

  it('leaves the garden model untouched at blend 0 (same values as the garden functions)', () => {
    setWorld(0)
    const g = createSample()
    for (let i = 0; i < 400; i++) {
      evaluateFirefly(data, i, 777.5, 1, 30, -12, s)
      ffHome(data, i, 30, -12, g)
      ffCluster(g.homeX, g.homeZ, data.e[i * 4], g)
      g.vis *= g.fade
      ffBrightness(data, i, 777.5, 1, g)
      ffPosition(data, i, 777.5, 1, g)
      expect(s.ib).toBe(0)
      expect(s.brightness).toBe(g.brightness)
      if (g.brightness > 0) expect([s.x, s.y, s.z]).toEqual([g.x, g.y, g.z])
    }
  })

  it('splits into crimson fireflies and pale lights, with a rare minority of watching pairs', () => {
    let pale = 0
    let eyes = 0
    let far = 0
    for (let i = 0; i < data.count; i++) {
      ffInvTraits(data.e[i * 4 + 3], s)
      pale += s.pale
      if (data.a[i * 4 + 2] > FF.invEyeTile) {
        far++
        eyes += ffInvIsEye(data.a[i * 4 + 2], s.hk1)
      }
    }
    expect(pale / data.count).toBeGreaterThan(FF.invPale - 0.03)
    expect(pale / data.count).toBeLessThan(FF.invPale + 0.03)
    expect(eyes).toBeGreaterThan(0)
    expect(eyes / far).toBeLessThan(0.01)
  })

  it('blinks irregularly but smoothly: long dark gaps, no pops, no strobing', () => {
    setWorld(1)
    let worst = 0
    let dark = 0
    let samples = 0
    for (let i = 0; i < 300; i++) {
      const o = i * 4
      let prev = ffInvFlash(data.c[o], data.c[o + 2], i, 1000)
      let prevG = ffInvGlow(data.c[o], data.c[o + 2], i, 1000)
      for (let k = 1; k < 12000; k++) {
        const t = 1000 + k / 1200
        const f = ffInvFlash(data.c[o], data.c[o + 2], i, t)
        const g = ffInvGlow(data.c[o], data.c[o + 2], i, t)
        worst = Math.max(worst, Math.abs(f - prev), Math.abs(g - prevG))
        if (f < 0.02) dark++
        samples++
        prev = f
        prevG = g
      }
    }
    expect(worst).toBeLessThan(0.05)
    expect(dark / samples).toBeGreaterThan(0.6) // mostly dark: the lights are rare and unsettling
  })

  it('vanishes whole groups suddenly and brings them back later (continuous, mostly present)', () => {
    let present = 0
    let n = 0
    let worst = 0
    for (let gi = 0; gi < 200; gi++) {
      const u = (gi * 0.618034) % 1
      const b = (gi * 0.414214) % 1
      let prev = ffInvVanish(u, b, 0)
      for (let k = 1; k < 4000; k++) {
        const v = ffInvVanish(u, b, k * 0.25)
        worst = Math.max(worst, Math.abs(v - prev))
        present += v
        n++
        prev = v
      }
    }
    expect(worst).toBeLessThan(0.4) // the ~1 s snap sampled at 4 Hz (a pop would be 1)
    expect(present / n).toBeGreaterThan(0.8)
    expect(present / n).toBeLessThan(0.99)
  })

  it('is present by day in the Inverted World (activity floor), never in the garden by day', () => {
    setWorld(0)
    expect(effectiveActivity(0)).toBe(0)
    setWorld(1)
    expect(effectiveActivity(0)).toBe(FF.invFloor)
    expect(activeCount(data, effectiveActivity(0))).toBeGreaterThan(0)
    setWorld(0)
  })

  it('the light picker stays exact in the Inverted World (settled, mid-wave, gathering, fracture)', () => {
    const cases: Array<Partial<FireflyWorld>> = [
      { outer: 1, inner: 1 },
      { outer: 0, inner: 1, waveX: 0, waveZ: 0, waveR: 12, waveW: 4 },
      { outer: 1, inner: 1, gather: 0.7 },
      { outer: 0, inner: 1, waveX: 5, waveZ: 3, waveR: 6, waveW: 3, fracture: 0.8 },
    ]
    const invPal = [new Color(1, 0.01, 0.03), new Color(0.75, 0.8, 0.9), new Color(0.35, 0.01, 0.04)]
    for (const w of cases) {
      Object.assign(ffWorld, createFireflyWorld(), w)
      const pruned = new FireflyLightPicker(data, { lights: 6 })
      const reference = new FireflyLightPicker(data, { lights: 6, exhaustive: true })
      const outP = Array.from({ length: 8 }, () => new Vector4())
      const outR = Array.from({ length: 8 }, () => new Vector4())
      const cam = new Vector3()
      const fwd = new Vector3()
      let lit = 0
      let violations = 0
      for (let f = 0; f < 120; f++) {
        const x = f * 0.03
        const z = 3 + f * 0.01
        cam.set(x, terrainHeight(x, z) + 1.55, z)
        const yaw = f * 0.01
        fwd.set(-Math.cos(yaw), -0.08, -Math.sin(yaw)).normalize()
        const t = 300 + f / 50
        pruned.update(t, 1, cam, fwd, outP, new Color(), PALETTE, invPal, t)
        reference.update(t, 1, cam, fwd, outR, new Color(), PALETTE, invPal, t)
        violations += reference.boundViolations
        for (let slot = 0; slot < 6; slot++) expect(pruned.selected[slot]).toBe(reference.selected[slot])
        for (let slot = 0; slot < 8; slot++) {
          expect(Math.abs(outP[slot].w - outR[slot].w)).toBeLessThan(1e-9)
          if (outR[slot].w > 0) lit++
        }
      }
      expect(violations).toBe(0)
      expect(lit).toBeGreaterThan(50)
    }
    setWorld(0)
  })

  it('gatherers circle the viewer, lights on the picker follow the model', () => {
    Object.assign(ffWorld, createFireflyWorld(), { outer: 1, inner: 1, gather: 1 })
    let gathered = 0
    for (let i = 0; i < data.count; i++) {
      evaluateFirefly(data, i, 500, 1, 40, 40, s)
      if (s.gather >= 1 && s.brightness > 0) {
        gathered++
        const d = Math.hypot(s.x - 40, s.z - 40)
        expect(d).toBeGreaterThanOrEqual(FF.invRingMin - 1e-6)
        expect(d).toBeLessThanOrEqual(FF_RING_MAX + 1e-6)
      }
    }
    expect(gathered).toBeGreaterThan(5)
    setWorld(0)
  })
})

describe('GLSL twin', () => {
  const glsl = fs.readFileSync(path.join(root, 'src/shaders/particles/fireflyModel.glsl'), 'utf8')
  const shaders = fs.readFileSync(path.join(root, 'src/shaders/particles/fireflyShaders.ts'), 'utf8')

  it('defines every FF_* constant the shaders use', () => {
    const defines = fireflyDefines()
    const used = new Set(`${glsl}\n${shaders}`.match(/\bFF_[A-Z0-9_]+\b/g) ?? [])
    expect(used.size).toBeGreaterThan(10)
    for (const name of used) expect(defines, name).toContain(`#define ${name} `)
  })

  it('implements every model function on both sides', () => {
    const ts = fs.readFileSync(path.join(root, 'src/systems/effects/fireflyModel.ts'), 'utf8')
    for (const fn of ['ffHome', 'ffCluster', 'ffEmergence', 'ffPulse', 'ffOwnFlash', 'ffSyncWeight', 'ffSyncFlash', 'ffEmber', 'ffBreathe', 'ffBrightness', 'ffPosition']) {
      expect(glsl, fn).toMatch(new RegExp(`\\b${fn}\\(`))
      expect(ts, fn).toMatch(new RegExp(`export function ${fn}\\(`))
    }
  })
})

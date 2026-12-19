import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  WIND_AXIS_X,
  WIND_AXIS_Z,
  windFrontAt,
  windGustAt,
  windStillAt,
  windVector,
  windWave,
} from '../../src/systems/wind/windField'
import { windState } from '../../src/systems/wind/windState'
import { invertedStrength, parseWindDebug, updateWind } from '../../src/systems/wind/windSystem'
import { cameraState } from '../../src/systems/camera/cameraState'
import { effectsUniforms } from '../../src/systems/effects/effectsUniforms'
import { sharedUniforms } from '../../src/systems/lighting/sharedUniforms'
import { worldUniforms } from '../../src/systems/world/worldUniforms'
import { worldState } from '../../src/systems/world/worldState'
import { mulberry32 } from '../../src/utils/math'

const root = path.resolve(import.meta.dirname, '../..')
const glsl = fs.readFileSync(path.join(root, 'src/shaders/common/wind.glsl'), 'utf8')

function snapshot() {
  return {
    dx: windState.direction.x,
    dz: windState.direction.y,
    strength: windState.strength,
    gust: windState.gust,
    scroll: windState.scroll,
    speed: windState.speed,
    ox: windState.offset.x,
    oz: windState.offset.y,
    gusts: windState.gusts.map((g) => g.clone()),
  }
}

function restore(s: ReturnType<typeof snapshot>) {
  windState.direction.set(s.dx, s.dz)
  windState.strength = s.strength
  windState.gust = s.gust
  windState.scroll = s.scroll
  windState.speed = s.speed
  windState.offset.set(s.ox, s.oz)
  s.gusts.forEach((g, i) => windState.gusts[i].copy(g))
}

describe('wind field (CPU twin of wind.glsl)', () => {
  it('uses the same pattern frame and keeps the public GLSL signatures', () => {
    const m = glsl.match(/EG_WIND_AXIS\s*=\s*vec2\(\s*([\d.]+)\s*,\s*([\d.]+)\s*\)/)
    expect(m).not.toBeNull()
    expect(Number(m![1])).toBe(WIND_AXIS_X)
    expect(Number(m![2])).toBe(WIND_AXIS_Z)
    expect(Math.hypot(WIND_AXIS_X, WIND_AXIS_Z)).toBeCloseTo(1, 5)
    expect(glsl).toMatch(/float egWindWave\(vec2 xz\)/)
    expect(glsl).toMatch(/vec2 egWindVector\(vec2 xz, float phase\)/)
    expect(glsl).toMatch(/vec3 egBend\(vec3 worldPos, vec3 root, float h01, float height, float flex, vec2 wind\)/)
    // the constants of the twin formulas appear in the shader
    for (const c of ['0.055, 0.022', '0.13, 0.07', '3.1, 7.7', 'uWindOffset * 1.3', '0.0071', '0.021', '0.047', '2.6 : 0.55', '0.22 + 0.78 * wave', '0.3 + 0.7 * wave * wave', 'phase * 1.6']) {
      expect(glsl, c).toContain(c)
    }
  })

  it('wave stays in [0, 1] and varies smoothly in space', () => {
    let lo = Infinity
    let hi = -Infinity
    let worst = 0
    for (let i = 0; i < 20000; i++) {
      const x = i * 0.73 - 7000
      const z = (i % 997) * 1.31
      const w = windWave(x, z)
      lo = Math.min(lo, w)
      hi = Math.max(hi, w)
      worst = Math.max(worst, Math.abs(windWave(x + 0.05, z) - w))
    }
    expect(lo).toBeGreaterThanOrEqual(0)
    expect(hi).toBeLessThanOrEqual(1)
    expect(hi - lo).toBeGreaterThan(0.6) // real waves, not a flat field
    expect(worst).toBeLessThan(0.05) // 5 cm apart: no seams
  })

  it('keeps the documented magnitudes: typical 0.1–0.6, strong gusts up to ~1.5', () => {
    const saved = snapshot()
    const rand = mulberry32(3)
    const out: [number, number] = [0, 0]
    const calm: number[] = []
    let max = 0
    for (let i = 0; i < 40000; i++) {
      windState.strength = 0.28 + rand() * 0.34
      windState.gusts.forEach((g) => (g.z = 0))
      const gusty = i % 4 === 0
      if (gusty) windState.gusts[0].set(rand() * 400 - 200, 12 + rand() * 16, 0.3 + rand() * 0.7, rand() * 100)
      const x = rand() * 2000 - 1000
      const z = rand() * 2000 - 1000
      windVector(x, z, rand(), rand() * 1000, out)
      const m = Math.hypot(out[0], out[1])
      if (!gusty) calm.push(m)
      max = Math.max(max, m)
    }
    calm.sort((a, b) => a - b)
    const q = (p: number) => calm[Math.floor(p * (calm.length - 1))]
    expect(q(0.1)).toBeGreaterThan(0.05)
    expect(q(0.5)).toBeGreaterThan(0.12)
    expect(q(0.5)).toBeLessThan(0.45)
    expect(q(0.95)).toBeLessThan(0.65)
    expect(max).toBeLessThan(1.6)
    restore(saved)
  })

  it('neighbouring plants are interconnected but never synchronised', () => {
    const out: [number, number] = [0, 0]
    const series = (phase: number, x: number) => {
      const s: number[] = []
      for (let k = 0; k < 600; k++) {
        windVector(x, 5, phase, 100 + k / 30, out)
        s.push(out[0])
      }
      return s
    }
    const corr = (a: number[], b: number[]) => {
      const ma = a.reduce((p, v) => p + v, 0) / a.length
      const mb = b.reduce((p, v) => p + v, 0) / b.length
      let num = 0
      let da = 0
      let db = 0
      for (let i = 0; i < a.length; i++) {
        num += (a[i] - ma) * (b[i] - mb)
        da += (a[i] - ma) ** 2
        db += (b[i] - mb) ** 2
      }
      return num / Math.sqrt(da * db)
    }
    const a = series(0.12, 10)
    const b = series(0.57, 10.4)
    const same = series(0.12, 10)
    expect(corr(a, same)).toBeCloseTo(1, 6)
    const c = corr(a, b)
    expect(c).toBeLessThan(0.98) // not in lockstep
    expect(c).toBeGreaterThan(-0.5) // but feeling the same breeze
  })
})

describe('wind system', () => {
  it('advects the pattern with the wind and never spins it when the wind veers', () => {
    const saved = snapshot()
    cameraState.position.set(3000, 2, -1200)
    // run ~40 minutes of wind at 30 Hz, sampling a point far from the origin
    let worst = 0
    let prev = windWave(3000, -1200)
    let maxDir = 0
    let minStrength = Infinity
    let maxStrength = -Infinity
    for (let i = 0; i < 72000; i++) {
      updateWind(1 / 30)
      const w = windWave(3000, -1200)
      worst = Math.max(worst, Math.abs(w - prev))
      prev = w
      maxDir = Math.max(maxDir, Math.abs(Math.hypot(windState.direction.x, windState.direction.y) - 1))
      minStrength = Math.min(minStrength, windState.strength)
      maxStrength = Math.max(maxStrength, windState.strength)
    }
    // at ≤ ~5 m/s over ≥ 18 m features the wave changes gently from frame to frame
    expect(worst).toBeLessThan(0.08)
    expect(maxDir).toBeLessThan(1e-9)
    expect(minStrength).toBeGreaterThan(0.2)
    expect(maxStrength).toBeLessThan(0.7)
    // the offset is the integral of direction × speed
    expect(Math.hypot(windState.offset.x, windState.offset.y)).toBeGreaterThan(1000)
    // uniforms mirror the state
    expect(effectsUniforms.uWindOffset.value.x).toBe(windState.offset.x)
    expect(sharedUniforms.uWindGust.value).toBe(windState.gust)
    restore(saved)
  })

  it('sends gusts across the meadow: they arrive, pass the viewer and move on', () => {
    const saved = snapshot()
    cameraState.position.set(0, 2, 0)
    let maxGust = 0
    let gustyFrames = 0
    let bandsSeen = 0
    const frames = 30 * 600
    for (let i = 0; i < frames; i++) {
      updateWind(1 / 30)
      maxGust = Math.max(maxGust, windState.gust)
      if (windState.gust > 0.15) gustyFrames++
      bandsSeen = Math.max(bandsSeen, windState.gusts.filter((g) => g.z > 0).length)
      expect(windGustAt(0, 0)).toBeLessThanOrEqual(1)
    }
    expect(maxGust).toBeGreaterThan(0.3) // gusts do reach the viewer
    expect(gustyFrames / frames).toBeGreaterThan(0.08) // regularly…
    expect(gustyFrames / frames).toBeLessThan(0.7) // …but not all the time
    expect(bandsSeen).toBeGreaterThanOrEqual(2) // several bands travelling at once
    restore(saved)
  })

  it('gust bands are local: strong under the band, calm far from it', () => {
    const saved = snapshot()
    windState.offset.set(0, 0)
    windState.gusts.forEach((g) => (g.z = 0))
    windState.gusts[0].set(0, 20, 1, 0)
    // along the wind axis through the band centre (find a patchy-strong spot across it)
    let best = 0
    let bestAcross = 0
    for (let c = -300; c <= 300; c += 3) {
      const x = -WIND_AXIS_Z * c
      const z = WIND_AXIS_X * c
      const g = windGustAt(x + 24 * Math.sin(c * 0.0071) * WIND_AXIS_X, z + 24 * Math.sin(c * 0.0071) * WIND_AXIS_Z)
      if (g > best) {
        best = g
        bestAcross = c
      }
    }
    expect(best).toBeGreaterThan(0.6)
    const bend = 24 * Math.sin(bestAcross * 0.0071)
    const at = (along: number) =>
      windGustAt((along + bend) * WIND_AXIS_X - WIND_AXIS_Z * bestAcross, (along + bend) * WIND_AXIS_Z + WIND_AXIS_X * bestAcross)
    expect(at(0)).toBeCloseTo(best, 6)
    expect(at(60)).toBeLessThan(0.01) // ahead of the sharp leading edge
    expect(at(-30)).toBeGreaterThan(at(30)) // long soft tail behind
    expect(at(-120)).toBeLessThan(0.01)
    restore(saved)
  })
})

function saveWorld() {
  const u = worldUniforms
  return {
    front: u.uInvFront.value.clone(),
    still: u.uInvStill.value.clone(),
    gaze: u.uInvGaze.value.clone(),
    state: u.uWorldState.value.clone(),
    blend: worldState.blend,
    hush: worldState.hush,
  }
}

function restoreWorld(s: ReturnType<typeof saveWorld>) {
  const u = worldUniforms
  u.uInvFront.value.copy(s.front)
  u.uInvStill.value.copy(s.still)
  u.uInvGaze.value.copy(s.gaze)
  u.uWorldState.value.copy(s.state)
  worldState.blend = s.blend
  worldState.hush = s.hush
}

describe('Inverted World wind (twin of wind.glsl)', () => {
  it('keeps the event and inverted constants in the shader', () => {
    for (const c of [
      'float egWindFrontAt(vec2 xz, float lag)',
      'float egWindStillAt(vec2 xz)',
      'u / 18.0',
      '2.8 : 0.12',
      'u / 6.5',
      'xz * 0.021 + vec2(4.1, -2.3)',
      'uInvStill.z * 0.6',
      '0.62 + phase * 0.38',
      '2.3 + phase * 1.7',
      'phase * 23.0',
      '0.3 + 0.1 * gust',
      '1.15 + 0.2 * f1',
      '1.0 + 0.9 * uInvFront.w',
      'egWindFrontAt(xz, phase * 1.6)',
    ]) {
      expect(glsl, c).toContain(c)
    }
  })

  it('global and patch stillness freeze the response', () => {
    const saved = saveWorld()
    const out: [number, number] = [0, 0]
    windVector(10, 10, 0.3, 50, out)
    const free = Math.hypot(out[0], out[1])
    expect(free).toBeGreaterThan(0)
    worldUniforms.uInvGaze.value.z = 1
    windVector(10, 10, 0.3, 50, out)
    expect(Math.hypot(out[0], out[1])).toBe(0)
    worldUniforms.uInvGaze.value.z = 0
    worldUniforms.uInvStill.value.set(0, 0, 30, 1)
    expect(windStillAt(5, 5)).toBe(1)
    expect(windStillAt(100, 0)).toBe(0)
    windVector(10, 10, 0.3, 50, out)
    expect(Math.hypot(out[0], out[1])).toBe(0)
    windVector(200, 10, 0.3, 50, out)
    expect(Math.hypot(out[0], out[1])).toBeGreaterThan(0)
    restoreWorld(saved)
  })

  it('a gust front sweeps outward: sharp leading edge, long tail, pushing away from its origin', () => {
    const saved = saveWorld()
    worldUniforms.uInvFront.value.set(0, 0, 300, 1)
    // along +z (the patchiness never removes the gust)
    const prof = (r: number) => windFrontAt(0, r, 0)
    expect(prof(300)).toBeGreaterThan(0.4)
    expect(prof(330)).toBeLessThan(0.05) // 30 m ahead: still calm
    expect(prof(250)).toBeGreaterThan(0.25) // 50 m behind: still blowing
    expect(prof(250)).toBeGreaterThan(prof(350))
    const out: [number, number] = [0, 0]
    windVector(0, 300, 0.5, 10, out)
    expect(out[1]).toBeGreaterThan(0.5) // pushed outward (+z)
    windVector(0, 300, 0.5, 10, out)
    expect(Math.hypot(out[0], out[1])).toBeLessThan(2.2)
    // no event: no front
    worldUniforms.uInvFront.value.set(0, 0, 300, 0)
    expect(windFrontAt(0, 300, 0)).toBe(0)
    restoreWorld(saved)
  })

  it('a ghost wave bows the meadow while the air falls dead', () => {
    const saved = saveWorld()
    const out: [number, number] = [0, 0]
    windVector(500, -40, 0.2, 30, out)
    const ambient = Math.hypot(out[0], out[1])
    worldUniforms.uInvFront.value.set(0, 0, 200, -1)
    windVector(500, -40, 0.2, 30, out)
    expect(Math.hypot(out[0], out[1])).toBeCloseTo(ambient * 0.1, 6) // far from the swell: windless
    // on the swell: bowed outward, even in total stillness
    worldUniforms.uInvGaze.value.z = 1
    windVector(200 - 0.2 * 1.6, 0, 0.2, 30, out)
    expect(out[0]).toBeGreaterThan(0.95)
    expect(Math.abs(out[1])).toBeLessThan(1e-3)
    restoreWorld(saved)
  })

  it('inverted oscillators: slower, heavier sway', () => {
    const saved = saveWorld()
    const out: [number, number] = [0, 0]
    const crossings = () => {
      let n = 0
      let prev = 0
      let mean = 0
      const s: number[] = []
      for (let k = 0; k < 3000; k++) {
        windVector(40, 40, 0.37, 100 + k / 30, out)
        s.push(out[0] * windState.direction.x + out[1] * windState.direction.y)
      }
      mean = s.reduce((a, b) => a + b, 0) / s.length
      for (const v of s) {
        const sg = Math.sign(v - mean)
        if (sg !== 0 && sg !== prev) n++
        if (sg !== 0) prev = sg
      }
      return n
    }
    const garden = crossings()
    worldUniforms.uWorldState.value.z = 1
    const inverted = crossings()
    expect(inverted).toBeLessThan(garden * 0.6)
    restoreWorld(saved)
  })
})

describe('Inverted World wind system', () => {
  it('stage 1 hush stills the meadow, then the wind returns', () => {
    const saved = snapshot()
    const world = saveWorld()
    cameraState.position.set(0, 2, 0)
    worldState.hush = 1
    for (let i = 0; i < 300; i++) updateWind(1 / 30)
    expect(windState.strength).toBeLessThan(0.03)
    for (const g of windState.gusts) expect(g.z).toBeLessThan(0.05)
    const out: [number, number] = [0, 0]
    windVector(3, 3, 0.4, 20, out)
    expect(Math.hypot(out[0], out[1])).toBeLessThan(0.06)
    worldState.hush = 0
    updateWind(1 / 30)
    expect(windState.strength).toBeGreaterThan(0.2)
    restoreWorld(world)
    restore(saved)
  })

  it('inverted character: irregular lulls, sudden direction shifts, fewer heavier gusts', () => {
    const saved = snapshot()
    const world = saveWorld()
    cameraState.position.set(0, 2, 0)
    const run = (blend: number) => {
      worldState.blend = blend
      let minS = Infinity
      let maxS = -Infinity
      let maxTurn = 0
      let spawns = 0
      const prevZ = windState.gusts.map((g) => g.z)
      const heading: number[] = []
      for (let i = 0; i < 30 * 900; i++) {
        updateWind(1 / 30)
        minS = Math.min(minS, windState.strength)
        maxS = Math.max(maxS, windState.strength)
        heading.push(Math.atan2(windState.direction.y, windState.direction.x))
        windState.gusts.forEach((g, k) => {
          if (prevZ[k] === 0 && g.z > 0) spawns++
          prevZ[k] = g.z
        })
      }
      for (let i = 90; i < heading.length; i++) maxTurn = Math.max(maxTurn, Math.abs(heading[i] - heading[i - 90]))
      return { minS, maxS, maxTurn, spawns }
    }
    const garden = run(0)
    const inv = run(1)
    expect(garden.minS).toBeGreaterThan(0.2)
    expect(inv.minS).toBeLessThan(0.1) // lulls
    expect(inv.maxS).toBeLessThan(0.7)
    expect(garden.maxTurn).toBeLessThan(0.15) // the garden only meanders
    expect(inv.maxTurn).toBeGreaterThan(0.4) // sudden shifts (within 3 s)
    expect(inv.spawns).toBeLessThan(garden.spawns * 0.75) // fewer gusts
    for (let t = 0; t < 2000; t += 0.5) {
      const s = invertedStrength(t)
      expect(s).toBeGreaterThanOrEqual(0)
      expect(s).toBeLessThan(0.7)
    }
    restoreWorld(world)
    restore(saved)
  })

  it('parses the debug event parameters', () => {
    expect(parseWindDebug('').front).toBeNull()
    expect(parseWindDebug('?invfront=1').front).toEqual({ amp: 1, dist: 300, speed: 14, period: 30 })
    expect(parseWindDebug('?invfront=-1,80,0').front).toEqual({ amp: -1, dist: 80, speed: 0, period: 30 })
    expect(parseWindDebug('?invfront=0').front).toBeNull()
    expect(parseWindDebug('?invstill=1&invgaze=0.5')).toMatchObject({ still: 1, gaze: 0.5 })
  })
})

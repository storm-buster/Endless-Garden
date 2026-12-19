import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import {
  computeEnvironment,
  createEnvironmentState,
  createWorldInput,
  type EnvironmentState,
  type EnvironmentWorldInput,
} from '../../src/systems/lighting/environment'
import { ENV_KEYFRAMES } from '../../src/systems/lighting/keyframes'
import { INV_KEYFRAMES } from '../../src/systems/lighting/invertedKeyframes'
import {
  bloodMoonDirection,
  bloodMoonPeriodVisibility,
  bloodMoonReveal,
  bloodMoonVisibility,
} from '../../src/systems/world/bloodMoon'
import { LIGHTNING, createLightning, lightningRate, stepLightning } from '../../src/systems/world/lightning'
import { createWorldState, evaluateTransition, TRANSITION } from '../../src/systems/world/worldState'
import { lowerTowardHorizon, slerpDirection } from '../../src/systems/time/celestial'
import { backdropLuminance, paletteContrast, uiPalette } from '../../src/components/ui/uiTheme'
import { luminance } from '../../src/utils/color'

const DEG = 180 / Math.PI

function inverted(over: Partial<EnvironmentWorldInput> = {}): EnvironmentWorldInput {
  return Object.assign(createWorldInput(), { blend: 1 }, over)
}

/** The channels that must never jump (colours by component, light as radiance). */
function snapshot(env: EnvironmentState): number[] {
  const colors = [
    env.skyZenith,
    env.skyHorizon,
    env.skyHorizonSun,
    env.sunGlow,
    env.skyGround,
    env.ambientSky,
    env.ambientGround,
    env.cloudLit,
    env.cloudShadow,
    env.mistColor,
    env.bloodMoonLight,
  ]
  const k = env.keyLightColor
  const i = env.keyLightIntensity
  return [
    ...colors.flatMap((c) => [c.r, c.g, c.b]),
    k.r * i,
    k.g * i,
    k.b * i,
    env.sunIntensity,
    env.ambientIntensity,
    env.starVisibility,
    env.fireflyActivity,
    env.translucency,
    env.exposure,
    env.bloomIntensity,
    env.fogDensity * 1000,
    env.fogHeightFalloff * 10,
    env.mist,
    env.cloudCoverage,
    env.saturation,
    env.contrast,
    env.warmth,
    env.vignette,
    env.golden,
    env.uiDarkness,
    env.keySunShare,
    env.bloodMoonVisibility,
    env.bloodMoonReveal,
  ]
}

describe('inverted keyframes', () => {
  it('are sorted, unique and use exactly the garden fields', () => {
    for (let i = 1; i < INV_KEYFRAMES.length; i++) expect(INV_KEYFRAMES[i].h).toBeGreaterThan(INV_KEYFRAMES[i - 1].h)
    const fields = Object.keys(ENV_KEYFRAMES[0]).sort()
    for (const k of INV_KEYFRAMES) expect(Object.keys(k).sort()).toEqual(fields)
  })
})

describe('settled Inverted World across 24 h', () => {
  it('is finite and continuous (0.01 h steps, no jumps)', () => {
    const env = createEnvironmentState()
    const world = inverted()
    let prev = snapshot(computeEnvironment(0, env, world))
    const prevDir = env.keyLightDirection.clone()
    let worst = 0
    let worstAt = 0
    let worstTurn = 0
    for (let s = 1; s <= 2400; s++) {
      const h = s / 100
      const cur = snapshot(computeEnvironment(h, env, world))
      for (let c = 0; c < cur.length; c++) {
        if (!Number.isFinite(cur[c])) throw new Error(`channel ${c} is not finite at ${h} h`)
        const d = Math.abs(cur[c] - prev[c])
        if (d > worst) {
          worst = d
          worstAt = h
        }
      }
      worstTurn = Math.max(worstTurn, prevDir.angleTo(env.keyLightDirection) * DEG)
      if (env.keyLightDirection.y <= 0) throw new Error(`key light from below the horizon at ${h} h`)
      prevDir.copy(env.keyLightDirection)
      prev = cur
    }
    expect(worst, `worst jump at ${worstAt} h`).toBeLessThan(0.08)
    // the shadow-casting light glides between the blood moon and the sun (no snaps)
    expect(worstTurn).toBeLessThan(4)
  })

  it('wraps seamlessly at midnight', () => {
    const a = snapshot(computeEnvironment(23.9999, createEnvironmentState(), inverted()))
    const b = snapshot(computeEnvironment(0, createEnvironmentState(), inverted()))
    for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(0.002)
  })

  it('follows the art direction: never cheerful, always readable', () => {
    const garden = createEnvironmentState()
    const env = createEnvironmentState()
    const world = inverted()
    for (let m = 0; m < 24 * 60; m += 10) {
      const h = m / 60
      computeEnvironment(h, garden)
      computeEnvironment(h, env, world)
      // drained and darker than the garden at every hour, but never black
      expect(env.saturation, `sat ${h}`).toBeLessThan(garden.saturation)
      expect(env.keyLightIntensity * Math.max(env.keyLightColor.g, 0.05)).toBeLessThan(
        Math.max(0.05, garden.keyLightIntensity * garden.keyLightColor.g),
      )
      expect(luminance(env.skyHorizon), `horizon ${h}`).toBeGreaterThan(0.002)
      expect(env.ambientIntensity * luminance(env.ambientSky), `ambient ${h}`).toBeGreaterThan(0.01)
      expect(env.uiDarkness).toBeGreaterThanOrEqual(0)
      expect(env.uiDarkness).toBeLessThanOrEqual(1)
      expect(paletteContrast(uiPalette(env.uiDarkness), backdropLuminance(env.uiDarkness))).toBeGreaterThanOrEqual(4.5)
    }

    // night: crimson key from the blood moon, cold silver sky light
    computeEnvironment(0.5, env, world)
    expect(env.keyIsSun).toBe(false)
    expect(env.keyLightColor.r).toBeGreaterThan(env.keyLightColor.g * 6)
    expect(env.bloodMoonLight.r).toBeGreaterThan(0.6)
    expect(env.ambientSky.b).toBeGreaterThanOrEqual(env.ambientSky.r)
    expect(env.keyLightDirection.distanceTo(env.bloodMoonDirection)).toBeLessThan(1e-6)

    // sunset: a blood-red horizon below the sun, crimson light
    computeEnvironment(18.6, env, world)
    expect(env.skyHorizonSun.r).toBeGreaterThan(env.skyHorizonSun.g * 8)
    expect(env.keyLightColor.r).toBeGreaterThan(env.keyLightColor.g * 5)

    // morning: grey and foggy, a weak cold sun
    computeEnvironment(8, env, world)
    computeEnvironment(8, garden)
    expect(env.fogDensity).toBeGreaterThan(garden.fogDensity * 2)
    expect(env.mist).toBeGreaterThan(0.7)
    expect(env.sunIntensity).toBeLessThan(garden.sunIntensity * 0.4)
    expect(env.warmth).toBeLessThan(0)

    // midnight is the blood moon's most magnificent hour
    const vis = [0, 3, 8, 14, 18.7, 22].map(bloodMoonPeriodVisibility)
    expect(vis[0]).toBeGreaterThanOrEqual(Math.max(...vis))
    expect(vis[2]).toBeLessThan(0.4)
  })
})

describe('blood moon', () => {
  it('moves continuously and stays above the horizon all day', () => {
    const prev = bloodMoonDirection(0)
    const cur = new Vector3()
    for (let s = 1; s <= 2400; s++) {
      bloodMoonDirection(s / 100, cur)
      expect(cur.y).toBeGreaterThan(Math.sin(3 / DEG))
      expect(prev.angleTo(cur) * DEG).toBeLessThan(0.5)
      prev.copy(cur)
    }
    // in front of the opening view (yaw 70° → direction (-sin, ·, -cos)) at sunset and night
    const view = new Vector3(-Math.sin(70 / DEG), 0, -Math.cos(70 / DEG))
    for (const h of [18.6, 20.2, 22.5, 0.5]) {
      const d = bloodMoonDirection(h)
      const flat = new Vector3(d.x, 0, d.z).normalize()
      expect(flat.angleTo(view) * DEG, `azimuth at ${h}`).toBeLessThan(25)
      expect(Math.asin(d.y) * DEG, `elevation at ${h}`).toBeLessThan(22)
    }
    expect(Math.asin(bloodMoonDirection(0).y) * DEG).toBeCloseTo(17, 0)
  })

  it('appears dark first, then rings, then turns crimson (and back)', () => {
    expect(bloodMoonVisibility(0)).toBe(0)
    expect(bloodMoonReveal(0)).toBe(0)
    expect(bloodMoonReveal(1)).toBeCloseTo(1, 9)
    let pv = 0
    let pr = 0
    for (let b = 0; b <= 1.0001; b += 0.01) {
      const v = bloodMoonVisibility(b)
      const r = bloodMoonReveal(b)
      expect(v).toBeGreaterThanOrEqual(pv)
      expect(r).toBeGreaterThanOrEqual(pr)
      pv = v
      pr = r
    }
    // the dark disc is fully there before the ring shows
    expect(bloodMoonVisibility(0.32)).toBeCloseTo(1, 6)
    expect(bloodMoonReveal(0.32)).toBeLessThan(0.05)
    // a ring stage around the middle of the blend
    expect(bloodMoonReveal(0.5)).toBeGreaterThan(0.15)
    expect(bloodMoonReveal(0.5)).toBeLessThan(0.35)
  })
})

describe('transition lighting', () => {
  it('is continuous through the whole timeline in both directions', () => {
    const env = createEnvironmentState()
    const input = createWorldInput()
    const ws = createWorldState()
    for (const from of ['garden', 'inverted'] as const) {
      for (const hour of [9, 13.5, 18.6, 22.5]) {
        let prev: number[] | null = null
        const prevDir = new Vector3()
        let worst = 0
        let worstTurn = 0
        for (let t = 0; t <= TRANSITION.duration + 1e-9; t += 0.01) {
          evaluateTransition(from, t, false, ws)
          input.blend = ws.blend
          input.fracture = ws.fracture
          const cur = snapshot(computeEnvironment(hour, env, input))
          if (!cur.every(Number.isFinite)) throw new Error(`non-finite value at t=${t} (${from}, ${hour} h)`)
          if (prev) {
            for (let c = 0; c < cur.length; c++) worst = Math.max(worst, Math.abs(cur[c] - prev[c]))
            // ignore the garden's own sun/moon swap while its light is ~0
            if (env.keyLightIntensity > 0.05) worstTurn = Math.max(worstTurn, prevDir.angleTo(env.keyLightDirection) * DEG)
          }
          prevDir.copy(env.keyLightDirection)
          prev = cur
        }
        expect(worst, `${from} @ ${hour} h`).toBeLessThan(0.08)
        expect(worstTurn, `${from} @ ${hour} h`).toBeLessThan(3)
      }
    }
  })

  it('fracture weakens the light and stretches the shadows, never below ~2°', () => {
    const garden = createEnvironmentState()
    const env = createEnvironmentState()
    for (const hour of [9, 13.5, 22.5, 18.9]) {
      computeEnvironment(hour, garden)
      computeEnvironment(hour, env, Object.assign(createWorldInput(), { fracture: 1 }))
      expect(env.keyLightIntensity).toBeCloseTo(garden.keyLightIntensity * 0.4, 9)
      const eg = Math.asin(garden.keyLightDirection.y) * DEG
      const ef = Math.asin(env.keyLightDirection.y) * DEG
      expect(ef).toBeLessThanOrEqual(eg + 0.01)
      expect(ef).toBeGreaterThan(Math.min(eg, 2) - 0.01)
      if (eg > 10) expect(ef).toBeLessThan(eg * 0.5)
      expect(env.warmth).toBeLessThanOrEqual(garden.warmth + 1e-12)
    }
  })

  it('lightning and the pulse brighten the right things', () => {
    const base = computeEnvironment(22.5, createEnvironmentState(), inverted())
    const flash = computeEnvironment(22.5, createEnvironmentState(), inverted({ lightning: 1 }))
    expect(flash.ambientSky.b).toBeGreaterThan(base.ambientSky.b + 0.2)
    expect(flash.skyZenith.b).toBeGreaterThan(base.skyZenith.b)
    expect(flash.uiDarkness).toBe(base.uiDarkness) // the UI never flickers
    expect(flash.keyLightIntensity).toBe(base.keyLightIntensity)
    const pulse = computeEnvironment(22.5, createEnvironmentState(), inverted({ moonSurge: 1 }))
    expect(pulse.keyLightIntensity).toBeGreaterThan(base.keyLightIntensity * 1.4)
    expect(pulse.bloodMoonPulse).toBeGreaterThan(0.75)
    // none of it reaches the garden
    const garden = computeEnvironment(22.5, createEnvironmentState())
    const g2 = computeEnvironment(22.5, createEnvironmentState(), Object.assign(createWorldInput(), { lightning: 1, moonSurge: 1 }))
    expect(g2.ambientSky.equals(garden.ambientSky)).toBe(true)
    expect(g2.keyLightIntensity).toBe(garden.keyLightIntensity)
  })
})

describe('celestial helpers', () => {
  it('slerps along the arc above the horizon and lowers toward the horizon', () => {
    const a = new Vector3(1, 0.05, 0).normalize()
    const b = new Vector3(-1, 0.05, 0.1).normalize()
    const out = new Vector3()
    for (let t = 0; t <= 1; t += 0.05) {
      slerpDirection(a, b, t, out)
      expect(out.length()).toBeCloseTo(1, 9)
      expect(out.y).toBeGreaterThan(0)
    }
    const d = new Vector3(0.3, 0.8, -0.4).normalize()
    lowerTowardHorizon(d, 1, 2 / DEG)
    expect(Math.asin(d.y) * DEG).toBeCloseTo(2, 6)
    expect(d.length()).toBeCloseTo(1, 9)
  })
})

describe('lightning', () => {
  function run(seed: number, seconds: number, hour: number, blend: number, reduced = false) {
    const s = createLightning(seed)
    const cues = createWorldState().cues
    const dt = 1 / 30
    let peak = 0
    let lit = 0
    const trace: number[] = []
    for (let i = 0; i < seconds * 30; i++) {
      const v = stepLightning(s, dt, hour, blend, reduced, cues)
      peak = Math.max(peak, v)
      if (v > 0) lit++
      if (i % 7 === 0) trace.push(v)
    }
    return { s, cues, peak, lit, trace }
  }

  it('never fires in the garden or at blend 0.5', () => {
    for (const blend of [0, 0.25, LIGHTNING.minBlend]) {
      const r = run(7, 3600, 15, blend)
      expect(r.s.strikes).toBe(0)
      expect(r.peak).toBe(0)
      expect(r.cues.thunderSeq).toBe(0)
    }
  })

  it('is deterministic for a seed', () => {
    const a = run(1234, 600, 14.5, 1)
    const b = run(1234, 600, 14.5, 1)
    const c = run(4321, 600, 14.5, 1)
    expect(a.trace).toEqual(b.trace)
    expect(a.cues).toEqual(b.cues)
    expect(a.trace).not.toEqual(c.trace)
  })

  it('flashes softly, more in the afternoon storm, with thunder cues', () => {
    const storm = run(99, 1200, 14.5, 1)
    const morning = run(99, 1200, 7.5, 1)
    expect(storm.s.strikes).toBeGreaterThan(morning.s.strikes)
    // ≈ 2.4 per minute in the storm (Poisson; minimum gap 5 s)
    expect(storm.s.strikes).toBeGreaterThan(25)
    expect(storm.s.strikes).toBeLessThan(80)
    expect(storm.peak).toBeLessThanOrEqual(1)
    expect(storm.peak).toBeGreaterThan(0.3)
    const cues = storm.cues
    expect(cues.thunderSeq).toBe(storm.s.strikes)
    expect(cues.thunderDistance).toBeGreaterThanOrEqual(LIGHTNING.minDistance)
    expect(cues.thunderDistance).toBeLessThanOrEqual(LIGHTNING.maxDistance)
    expect(cues.thunderAzimuth).toBeGreaterThanOrEqual(0)
    expect(cues.thunderAzimuth).toBeLessThan(Math.PI * 2)
    expect(cues.thunderPower).toBeGreaterThan(0)
    expect(cues.thunderPower).toBeLessThanOrEqual(1)
    // the flash sits in the sky (inside the clouds, 2-9 km away)
    const d = storm.s.direction
    expect(d.length()).toBeCloseTo(1, 9)
    expect(d.y).toBeGreaterThan(Math.sin(9 / DEG))
    expect(lightningRate(14.5)).toBeGreaterThan(lightningRate(7.5) * 3)
  })

  it('reduced effects: rarer, single, half intensity', () => {
    const full = run(5, 1200, 14.5, 1)
    const reduced = run(5, 1200, 14.5, 1, true)
    expect(reduced.s.strikes).toBeLessThan(full.s.strikes)
    expect(reduced.s.strikes).toBeGreaterThan(0)
    expect(reduced.peak).toBeLessThanOrEqual(LIGHTNING.reducedPeak + 1e-9)
    expect(reduced.s.count).toBe(1)
  })

  it('has no harsh strobing: rises over several frames, never jumps to full', () => {
    const s = createLightning(3)
    const dt = 1 / 60
    let prev = 0
    let worstRise = 0
    for (let i = 0; i < 60 * 600; i++) {
      const v = stepLightning(s, dt, 14.5, 1, false, null)
      worstRise = Math.max(worstRise, v - prev)
      prev = v
    }
    expect(s.strikes).toBeGreaterThan(5)
    expect(worstRise).toBeLessThan(0.45)
  })
})

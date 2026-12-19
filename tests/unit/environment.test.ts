import { describe, expect, it } from 'vitest'
import { Vector3 } from 'three'
import {
  computeEnvironment,
  createEnvironmentState,
  createWorldInput,
  type EnvironmentState,
} from '../../src/systems/lighting/environment'
import { moonDirection, sunDirection, SUNRISE_HOUR, SUNSET_HOUR } from '../../src/systems/time/celestial'
import { MonotoneTrack } from '../../src/utils/monotoneSpline'
import { ENV_KEYFRAMES } from '../../src/systems/lighting/keyframes'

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
  ]
  return [
    ...colors.flatMap((c) => [c.r, c.g, c.b]),
    env.keyLightIntensity,
    env.ambientIntensity,
    env.starVisibility,
    env.fireflyActivity,
    env.translucency,
    env.exposure,
    env.bloomIntensity,
    env.fogDensity * 1000,
    env.mist,
    env.saturation,
    env.warmth,
  ]
}

describe('celestial model', () => {
  it('rises in the east and sets in the west', () => {
    expect(SUNRISE_HOUR).toBeGreaterThan(5.5)
    expect(SUNRISE_HOUR).toBeLessThan(6.2)
    expect(SUNSET_HOUR).toBeGreaterThan(18.6)
    expect(SUNSET_HOUR).toBeLessThan(19.2)
    const morning = sunDirection(7)
    const evening = sunDirection(18)
    expect(morning.y).toBeGreaterThan(0)
    expect(morning.x).toBeGreaterThan(0.5) // east = +X
    expect(evening.x).toBeLessThan(-0.5) // west = -X
    expect(sunDirection(12.4).y).toBeGreaterThan(0.75)
    expect(sunDirection(0).y).toBeLessThan(-0.3)
  })

  it('keeps the moon high at night', () => {
    expect(moonDirection(0).y).toBeGreaterThan(0.6)
    expect(moonDirection(21).y).toBeGreaterThan(0.3)
    expect(moonDirection(13).y).toBeLessThan(0)
  })
})

describe('environment timeline', () => {
  it('changes smoothly — no abrupt switches anywhere in the 24 h cycle', () => {
    const env = createEnvironmentState()
    let prev = snapshot(computeEnvironment(0, env))
    let worst = 0
    let worstAt = 0
    for (let minute = 1; minute <= 24 * 60; minute++) {
      const cur = snapshot(computeEnvironment(minute / 60, env))
      for (let i = 0; i < cur.length; i++) {
        const d = Math.abs(cur[i] - prev[i])
        if (d > worst) {
          worst = d
          worstAt = minute
        }
      }
      prev = cur
    }
    // largest per-minute change of any channel stays small (no pops)
    expect(worst, `worst jump at minute ${worstAt}`).toBeLessThan(0.12)
  })

  it('matches the art direction at key moments', () => {
    const env = createEnvironmentState()
    computeEnvironment(12.4, env)
    expect(env.starVisibility).toBe(0)
    expect(env.fireflyActivity).toBe(0)
    expect(env.keyIsSun).toBe(true)
    expect(env.skyZenith.b).toBeGreaterThan(env.skyZenith.r * 3) // a rich blue sky

    computeEnvironment(18.95, env)
    expect(env.skyHorizonSun.r).toBeGreaterThan(env.skyHorizonSun.b * 4) // orange sunset band
    expect(env.fireflyActivity).toBeGreaterThan(0.1) // first fireflies

    computeEnvironment(23.5, env)
    expect(env.starVisibility).toBeGreaterThan(0.9)
    expect(env.fireflyActivity).toBeGreaterThan(0.9)
    expect(env.keyIsSun).toBe(false) // moonlight
    expect(env.moonIntensity).toBeGreaterThan(0.2)
  })

  it('wraps seamlessly at midnight', () => {
    const a = snapshot(computeEnvironment(23.999, createEnvironmentState()))
    const b = snapshot(computeEnvironment(0.0, createEnvironmentState()))
    for (let i = 0; i < a.length; i++) expect(Math.abs(a[i] - b[i])).toBeLessThan(0.01)
  })

  it('never lights the scene from below the horizon', () => {
    const env = createEnvironmentState()
    const down = new Vector3()
    for (let m = 0; m < 24 * 60; m += 5) {
      computeEnvironment(m / 60, env)
      down.copy(env.keyLightDirection)
      expect(down.y).toBeGreaterThan(0.0)
    }
  })

  it('keyframes are sorted and unique', () => {
    for (let i = 1; i < ENV_KEYFRAMES.length; i++) expect(ENV_KEYFRAMES[i].h).toBeGreaterThan(ENV_KEYFRAMES[i - 1].h)
  })
})

/** Every number / boolean of the state (colours and vectors by component), keyed by path. */
function flatten(o: unknown, prefix = '', out = new Map<string, number | boolean>()): Map<string, number | boolean> {
  if (typeof o === 'number' || typeof o === 'boolean') out.set(prefix, o)
  else if (o && typeof o === 'object') {
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (typeof v !== 'function') flatten(v, prefix ? `${prefix}.${k}` : k, out)
    }
  }
  return out
}

describe('garden unchanged by the Inverted World', () => {
  it('is bit-identical at blend 0 for every field over the whole day', () => {
    const garden = createEnvironmentState()
    const blended = createEnvironmentState()
    const world = createWorldInput()
    // amounts that must have no effect while the blend and the fracture are 0
    world.moonBreath = 0.7
    const bad: string[] = []
    let fields = 0
    for (let m = 0; m <= 24 * 60; m += 3) {
      const h = m / 60 + 0.0013
      const a = flatten(computeEnvironment(h, garden))
      const b = flatten(computeEnvironment(h, blended, world))
      for (const [k, v] of a) {
        fields++
        if (!Object.is(b.get(k), v) && bad.length < 8) bad.push(`${k} @ ${h.toFixed(3)} h: ${b.get(k)} ≠ ${v}`)
      }
    }
    expect(bad).toEqual([])
    expect(fields).toBeGreaterThan(30000)
  })
})

describe('monotone track', () => {
  it('does not overshoot between keys', () => {
    const t = new MonotoneTrack([0, 1, 2, 3, 4], [[0], [0], [1], [1], [0.2]])
    const out = [0]
    for (let x = 0; x <= 4; x += 0.01) {
      t.evaluate(x, out)
      expect(out[0]).toBeGreaterThanOrEqual(-1e-9)
      expect(out[0]).toBeLessThanOrEqual(1 + 1e-9)
    }
  })
})

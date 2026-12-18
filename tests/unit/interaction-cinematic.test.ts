import { describe, expect, it } from 'vitest'
import { terrainHeight } from '../../src/systems/terrain/heightField'
import {
  DIRECTOR_LIMITS,
  celestialWeights,
  createDirector,
  createDirectorOutput,
  stepDirector,
} from '../../src/components/controls/director'
import { angleDelta, yawOf } from '../../src/components/controls/angles'
import { CameraController, type ControllerInput } from '../../src/components/controls/cameraController'
import { computeEnvironment, createEnvironmentState } from '../../src/systems/lighting/environment'

const none: ControllerInput = { moveX: 0, moveY: 0, run: false, jumpPressed: false, jumpHeld: false, lookYaw: 0, lookPitch: 0 }
const settings = { headBob: true, aspect: 16 / 9 }

describe('cinematic director', () => {
  it('is deterministic for a seed', () => {
    const env = computeEnvironment(15, createEnvironmentState())
    const a = createDirector(5, 0)
    const b = createDirector(5, 0)
    const oa = createDirectorOutput()
    const ob = createDirectorOutput()
    for (let i = 0; i < 600; i++) {
      stepDirector(a, 1 / 30, env, oa)
      stepDirector(b, 1 / 30, env, ob)
    }
    expect(oa.lookYaw).toBe(ob.lookYaw)
    expect(oa.altitude).toBe(ob.altitude)
  })

  it('alternates low glides and vistas within the art-directed ranges', () => {
    const env = computeEnvironment(16.5, createEnvironmentState())
    const d = createDirector(11, 0)
    const o = createDirectorOutput()
    let low = 0
    let high = 0
    let n = 0
    for (let t = 0; t < 3600; t += 0.5) {
      stepDirector(d, 0.5, env, o)
      n++
      expect(o.altitude).toBeGreaterThanOrEqual(DIRECTOR_LIMITS.lowMin - 1e-9)
      expect(o.altitude).toBeLessThanOrEqual(DIRECTOR_LIMITS.highMax + 1e-9)
      expect(o.lookPitch).toBeGreaterThanOrEqual(DIRECTOR_LIMITS.pitchMin)
      expect(o.lookPitch).toBeLessThanOrEqual(DIRECTOR_LIMITS.pitchMax)
      expect(o.speed).toBeGreaterThan(0.2)
      expect(o.speed).toBeLessThan(3.5)
      if (o.altitude <= 1.25) low++
      if (o.altitude >= 4) high++
    }
    expect(low / n).toBeGreaterThan(0.35) // mostly among the flowers
    expect(high / n).toBeGreaterThan(0.05) // but regularly rising for vistas
  })

  it('tends to face the setting sun and the night moon', () => {
    for (const [hour, body] of [
      [18.7, 'sun'],
      [23.5, 'moon'],
    ] as const) {
      const env = computeEnvironment(hour, createEnvironmentState())
      const w = celestialWeights(env)
      expect(w[body]).toBeGreaterThan(0.4)
      const dir = body === 'sun' ? env.sunDirection : env.moonDirection
      const target = yawOf(dir.x, dir.z)
      const d = createDirector(3, target + 2.5) // starts facing away
      const o = createDirectorOutput()
      let facing = 0
      let n = 0
      for (let t = 0; t < 1800; t += 0.5) {
        stepDirector(d, 0.5, env, o)
        if (t > 120) {
          n++
          if (Math.abs(angleDelta(o.lookYaw, target)) < Math.PI / 4) facing++
        }
      }
      expect(facing / n, `${body} at ${hour}`).toBeGreaterThan(0.6)
    }
  })

  it('travels endlessly through the meadow without clipping or jerks', () => {
    const env = computeEnvironment(19, createEnvironmentState())
    const c = new CameraController(0, 0, 1.2, 0, 1.55, terrainHeight, 42)
    c.setMode('cinematic')
    const dt = 1 / 30
    let minClear = Infinity
    let maxClear = 0
    let prevYaw = c.pose.yaw
    let worstYawRate = 0
    let travelled = 0
    let px = c.walk.x
    let pz = c.walk.z
    for (let i = 0; i < 30 * 60 * 12; i++) {
      c.update(dt, none, env, settings, terrainHeight)
      const clear = c.pose.y - terrainHeight(c.pose.x, c.pose.z)
      minClear = Math.min(minClear, clear)
      maxClear = Math.max(maxClear, clear)
      worstYawRate = Math.max(worstYawRate, Math.abs(angleDelta(prevYaw, c.pose.yaw)) / dt)
      prevYaw = c.pose.yaw
      travelled += Math.hypot(c.walk.x - px, c.walk.z - pz)
      px = c.walk.x
      pz = c.walk.z
      if (i > 30 * 8) {
        // once the blend is complete the lens frames flowers (2–8 m) or vistas (≤ 40 m)
        expect(c.pose.focusDistance).toBeGreaterThan(1.9)
        expect(c.pose.focusDistance).toBeLessThanOrEqual(40.5)
      }
    }
    expect(minClear).toBeGreaterThan(0.55 - 1e-6)
    expect(maxClear).toBeGreaterThan(3)
    expect(maxClear).toBeLessThan(9.5)
    expect(worstYawRate).toBeLessThan(0.6) // slow, operator-like pans
    expect(travelled).toBeGreaterThan(400) // 12 minutes of gliding
  })

  it('glances with the mouse in cinematic mode and relaxes back to the shot', () => {
    const env = computeEnvironment(14, createEnvironmentState())
    const c = new CameraController(0, 0, 0, 0, 1.55, terrainHeight, 9)
    c.setMode('cinematic')
    for (let i = 0; i < 300; i++) c.update(1 / 60, none, env, settings, terrainHeight)
    c.update(1 / 60, { ...none, lookYaw: 0.6 }, env, settings, terrainHeight)
    for (let i = 0; i < 30; i++) c.update(1 / 60, none, env, settings, terrainHeight)
    expect(c.offsetYawSmooth).toBeGreaterThan(0.4)
    for (let i = 0; i < 60 * 12; i++) c.update(1 / 60, none, env, settings, terrainHeight)
    expect(Math.abs(c.offsetYawSmooth)).toBeLessThan(0.05)
  })
})

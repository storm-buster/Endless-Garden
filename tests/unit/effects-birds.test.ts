import { describe, expect, it } from 'vitest'
import { BIRDS_PER_FLOCK, BirdFlocks, MAX_FLOCKS, flockRate } from '../../src/systems/effects/birdFlocks'
import { computeEnvironment, createEnvironmentState } from '../../src/systems/lighting/environment'

describe('bird flocks', () => {
  it('fly by day — most often in the morning — and never at night', () => {
    const env = createEnvironmentState()
    const rate = (h: number) => flockRate(computeEnvironment(h, env).phases)
    expect(rate(0)).toBe(0)
    expect(rate(23)).toBe(0)
    expect(rate(9)).toBeGreaterThan(rate(13.5))
    expect(rate(13.5)).toBeGreaterThan(0)
    expect(rate(17)).toBeGreaterThan(0)
  })

  it('schedules occasional flocks that cross the view 180–700 m away', () => {
    const flocks = new BirdFlocks(() => 10)
    const view = { x: 100, z: -50, yaw: 0.5 }
    let spawned = 0
    let lastStart = Number.NEGATIVE_INFINITY
    let maxActive = 0
    for (let f = 0; f < 60 * 60 * 10; f++) {
      const t = f / 60
      flocks.update(t, 1, view)
      maxActive = Math.max(maxActive, flocks.active)
      for (let i = 0; i < MAX_FLOCKS; i++) {
        const a = flocks.uniforms.a[i]
        if (a.z > lastStart && a.z <= t) {
          lastStart = a.z
          spawned++
          const b = flocks.uniforms.b[i]
          const c = flocks.uniforms.c[i]
          // closest approach (the middle of the path) relative to the viewer
          const mx = a.x + (b.x * a.w) / 2 - view.x
          const mz = a.y + (b.y * a.w) / 2 - view.z
          const d = Math.hypot(mx, mz)
          expect(d).toBeGreaterThanOrEqual(179)
          expect(d).toBeLessThanOrEqual(701)
          // in front of the viewer (yaw 0 looks toward −Z, positive toward −X)
          const lookX = -Math.sin(view.yaw)
          const lookZ = -Math.cos(view.yaw)
          expect((mx * lookX + mz * lookZ) / d).toBeGreaterThan(0.4)
          expect(b.z).toBeGreaterThanOrEqual(10 + 40)
          expect(b.z).toBeLessThanOrEqual(10 + 110)
          expect(b.w).toBeGreaterThanOrEqual(4)
          expect(b.w).toBeLessThanOrEqual(BIRDS_PER_FLOCK)
          expect(c.w).toBeGreaterThan(0.5) // wingspan (m)
        }
      }
    }
    // 10 minutes of a bright morning: a handful of flocks, never a crowd
    expect(spawned).toBeGreaterThanOrEqual(6)
    expect(spawned).toBeLessThanOrEqual(30)
    expect(maxActive).toBeLessThanOrEqual(MAX_FLOCKS)
  })

  it('shows a flock already crossing the view when the garden opens by day', () => {
    const flocks = new BirdFlocks()
    flocks.update(5, 1, { x: 0, z: 0, yaw: 1.2 })
    expect(flocks.active).toBe(1)
    const night = new BirdFlocks()
    for (let f = 0; f < 600; f++) night.update(f / 10, 0, { x: 0, z: 0, yaw: 0 })
    expect(night.active).toBe(0)
  })
})

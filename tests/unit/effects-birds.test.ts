import { describe, expect, it } from 'vitest'
import {
  BIRDS_PER_FLOCK,
  BirdFlocks,
  MAX_FLOCKS,
  birdWorldPresence,
  flockRate,
  type BirdWorldPresence,
} from '../../src/systems/effects/birdFlocks'
import { computeEnvironment, createEnvironmentState } from '../../src/systems/lighting/environment'
import { createWorldState, evaluateTransition } from '../../src/systems/world/worldState'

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

describe('birds and the Inverted World', () => {
  const p: BirdWorldPresence = { life: 0, visibility: 0, scatter: 0 }
  const at = (from: 'garden' | 'inverted', t: number) => {
    const s = evaluateTransition(from, t, false, createWorldState(from))
    return { ...birdWorldPresence(s, p) }
  }

  it('leaves the garden untouched', () => {
    const settled = birdWorldPresence(createWorldState('garden'), p)
    expect(settled).toEqual({ life: 1, visibility: 1, scatter: 0 })
  })

  it('scatter and fade smoothly during the hush, gone before the wave', () => {
    let prev = at('garden', 0)
    expect(prev.visibility).toBe(1)
    for (let t = 0.05; t <= 2.0001; t += 0.05) {
      const q = at('garden', t)
      expect(q.visibility).toBeLessThanOrEqual(prev.visibility + 1e-9)
      expect(q.scatter).toBeGreaterThanOrEqual(prev.scatter - 1e-9)
      // never pops: small steps only
      expect(prev.visibility - q.visibility).toBeLessThan(0.08)
      prev = q
    }
    expect(at('garden', 1).scatter).toBeGreaterThan(0.3)
    expect(at('garden', 2).visibility).toBe(0)
    expect(at('garden', 4).visibility).toBe(0)
    expect(birdWorldPresence(createWorldState('inverted'), p).visibility).toBe(0)
  })

  it('return only once the garden is restored (settle)', () => {
    for (const t of [1, 3, 5, 5.7]) expect(at('inverted', t).life).toBe(0)
    expect(at('inverted', 6.7).life).toBeGreaterThan(0.2)
    expect(at('inverted', 6.7).scatter).toBe(0)
    expect(at('inverted', 7.6).life).toBe(1)
  })

  it('clear() empties the sky and resume() brings the next flock forward', () => {
    const flocks = new BirdFlocks()
    flocks.update(5, 1, { x: 0, z: 0, yaw: 0 })
    expect(flocks.active).toBe(1)
    flocks.clear()
    flocks.update(5.1, 0, { x: 0, z: 0, yaw: 0 })
    expect(flocks.active).toBe(0)
    flocks.resume(6, 4)
    for (let f = 0; f <= 50; f++) flocks.update(6 + f / 10, 1, { x: 0, z: 0, yaw: 0 })
    expect(flocks.active).toBe(1)
  })
})

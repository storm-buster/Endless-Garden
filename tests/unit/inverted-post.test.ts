import { describe, expect, it } from 'vitest'
import {
  INVERTED_POST,
  computeInvertedPost,
  createInvertedPostParams,
  type InvertedPostParams,
} from '../../src/components/scene/effects/invertedPost'
import { TRANSITION, createWorldState, evaluateTransition, type WorldState } from '../../src/systems/world/worldState'

function at(from: 'garden' | 'inverted', t: number, reduced = false): WorldState {
  const s = createWorldState(from)
  s.reducedEffects = reduced
  return evaluateTransition(from, t, reduced, s)
}

function post(s: WorldState): InvertedPostParams {
  return computeInvertedPost(s, createInvertedPostParams())
}

describe('inverted post-processing parameters', () => {
  it('leaves the garden untouched (every amount 0, sun shafts fully on)', () => {
    const p = post(createWorldState('garden'))
    expect(p.look + p.drain + p.grain + p.lift + p.aberration + p.haze + p.ripple + p.vignette).toBe(0)
    expect(p.rippleRadius).toBe(0)
    expect(p.bloomThreshold).toBe(0.95)
    expect(p.bloomScale).toBe(1)
    expect(p.sunShafts).toBe(1)
    expect(p.moonShafts).toBe(0)
  })

  it('settled Inverted World: full look, grain, lifted blacks, moon shafts, no lens transients', () => {
    const p = post(createWorldState('inverted'))
    expect(p.look).toBe(1)
    expect(p.drain).toBe(0)
    expect(p.grain).toBeCloseTo(INVERTED_POST.grain)
    expect(p.lift).toBe(1)
    expect(p.aberration + p.haze + p.ripple).toBe(0)
    expect(p.bloomThreshold).toBeGreaterThan(0.95)
    expect(p.bloomThreshold).toBeLessThan(1.4)
    expect(p.sunShafts).toBe(0)
    expect(p.moonShafts).toBe(1)
  })

  it('stage 2 drains colour before the wave arrives, then the blend takes over', () => {
    const before = post(at('garden', 3.0)) // fracture high, blend still 0
    expect(before.look).toBe(0)
    expect(before.drain).toBeGreaterThan(0.5)
    const after = post(at('garden', 7.0)) // blend ≈ 1
    expect(after.look).toBeGreaterThan(0.99)
    expect(after.drain).toBeLessThan(0.02)
    // drain never exceeds the fracture envelope
    for (let t = 0; t <= TRANSITION.duration; t += 0.1) {
      const s = at('garden', t)
      const p = post(s)
      expect(p.drain).toBeLessThanOrEqual(s.fracture + 1e-9)
      expect(p.drain).toBeGreaterThanOrEqual(0)
    }
  })

  it('the garden sun shafts fade away before the blood moon shafts arrive (never both)', () => {
    for (const from of ['garden', 'inverted'] as const) {
      for (let t = 0; t <= TRANSITION.duration; t += 0.05) {
        const p = post(at(from, t))
        expect(p.sunShafts * p.moonShafts).toBe(0)
      }
    }
    expect(post(at('garden', 2.6)).sunShafts).toBe(0) // eclipse: already gone before the wave
  })

  it('lens transients peak around the wave launch and vanish with reduced effects', () => {
    const launch = post(at('garden', TRANSITION.waveStart + 0.25))
    expect(launch.aberration).toBeGreaterThan(0.6 * INVERTED_POST.aberration)
    expect(launch.haze).toBeGreaterThan(0)
    expect(launch.ripple).toBeGreaterThan(0)
    expect(launch.rippleRadius).toBeGreaterThan(0)
    const reduced = post(at('garden', TRANSITION.waveStart + 0.25, true))
    expect(reduced.aberration + reduced.haze + reduced.ripple).toBe(0)
    // the ripple ring travels outward
    const a = post(at('garden', 3.3)).rippleRadius
    const b = post(at('garden', 3.9)).rippleRadius
    expect(b).toBeGreaterThan(a)
    // and is gone once it has crossed the frame
    expect(post(at('garden', 5.0)).ripple).toBe(0)
  })

  it('grain is much weaker with reduced effects', () => {
    const full = post(createWorldState('inverted'))
    const s = createWorldState('inverted')
    s.reducedEffects = true
    const reduced = post(s)
    expect(reduced.grain).toBeGreaterThan(0)
    expect(reduced.grain).toBeLessThan(0.5 * full.grain)
  })

  it('is continuous over the timeline in both directions', () => {
    for (const from of ['garden', 'inverted'] as const) {
      let prev = post(at(from, 0))
      for (let t = 0.02; t <= TRANSITION.duration; t += 0.02) {
        const p = post(at(from, t))
        expect(Math.abs(p.look - prev.look)).toBeLessThan(0.05)
        expect(Math.abs(p.drain - prev.drain)).toBeLessThan(0.05)
        expect(Math.abs(p.sunShafts - prev.sunShafts)).toBeLessThan(0.08)
        expect(Math.abs(p.moonShafts - prev.moonShafts)).toBeLessThan(0.08)
        expect(Math.abs(p.ripple - prev.ripple)).toBeLessThan(0.002)
        prev = p
      }
    }
  })
})

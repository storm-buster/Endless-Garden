import { describe, expect, it } from 'vitest'
import {
  TRANSITION,
  createWorldState,
  evaluateTransition,
  settleWorld,
  stepWorld,
  waveRadiusAt,
  type WorldState,
} from '../../src/systems/world/worldState'

const DT = 1 / 60

function run(s: WorldState, target: 'garden' | 'inverted', seconds: number, cam = { x: 10, z: -4 }): void {
  const steps = Math.round(seconds / DT)
  for (let i = 0; i < steps; i++) stepWorld(s, target, DT, cam.x, cam.z)
}

describe('world transition state machine', () => {
  it('starts settled in the garden with every envelope at zero', () => {
    const s = createWorldState()
    expect(s.from).toBe('garden')
    expect(s.blend).toBe(0)
    expect(s.outer).toBe(0)
    expect(s.inner).toBe(0)
    expect(s.hush + s.fracture + s.settle + s.distortion + s.aberration).toBe(0)
    expect(s.transitioning).toBe(false)
  })

  it('does nothing while the target equals the settled world', () => {
    const s = createWorldState()
    expect(stepWorld(s, 'garden', DT, 0, 0)).toBe(false)
    expect(s.blend).toBe(0)
  })

  it('enters the Inverted World in TRANSITION.duration seconds and settles exactly', () => {
    const s = createWorldState()
    run(s, 'inverted', TRANSITION.duration * 0.5)
    expect(s.transitioning).toBe(true)
    expect(s.direction).toBe(1)
    expect(s.outer).toBe(0)
    expect(s.inner).toBe(1)
    run(s, 'inverted', TRANSITION.duration * 0.5 + 0.2)
    expect(s.from).toBe('inverted')
    expect(s.blend).toBe(1)
    expect(s.outer).toBe(1)
    expect(s.inner).toBe(1)
    expect(s.transitioning).toBe(false)
    expect(s.hush + s.fracture + s.settle + s.distortion + s.aberration).toBe(0)
  })

  it('anchors the wave where the player stood when the transition began', () => {
    const s = createWorldState()
    stepWorld(s, 'inverted', DT, 123, -45)
    run(s, 'inverted', 2, { x: 200, z: 200 })
    expect(s.wave.x).toBe(123)
    expect(s.wave.z).toBe(-45)
  })

  it('returns to the garden with the mirrored blend', () => {
    const s = createWorldState('inverted')
    run(s, 'garden', TRANSITION.duration * 0.5)
    expect(s.outer).toBe(1)
    expect(s.inner).toBe(0)
    expect(s.blend).toBeGreaterThan(0)
    expect(s.blend).toBeLessThan(1)
    run(s, 'garden', TRANSITION.duration)
    expect(s.from).toBe('garden')
    expect(s.blend).toBe(0)
  })

  it('every envelope is continuous at 60 fps (no jumps), both directions', () => {
    for (const from of ['garden', 'inverted'] as const) {
      const s = createWorldState(from)
      const target = from === 'garden' ? 'inverted' : 'garden'
      let prev = { ...s, wave: { ...s.wave } }
      const steps = Math.round(TRANSITION.duration / DT) - 2
      for (let i = 0; i < steps; i++) {
        stepWorld(s, target, DT, 0, 0)
        expect(Math.abs(s.blend - prev.blend)).toBeLessThan(0.02)
        expect(Math.abs(s.hush - prev.hush)).toBeLessThan(0.03)
        expect(Math.abs(s.fracture - prev.fracture)).toBeLessThan(0.03)
        expect(Math.abs(s.settle - prev.settle)).toBeLessThan(0.03)
        expect(Math.abs(s.distortion - prev.distortion)).toBeLessThan(0.05)
        expect(Math.abs(s.aberration - prev.aberration)).toBeLessThan(0.06)
        prev = { ...s, wave: { ...s.wave } }
      }
    }
  })

  it('pressing I again mid-transition rewinds continuously back to the start world', () => {
    const s = createWorldState()
    run(s, 'inverted', 4.0)
    const blendAt4 = s.blend
    const t4 = s.t
    stepWorld(s, 'garden', DT, 0, 0)
    expect(s.direction).toBe(-1)
    expect(Math.abs(s.blend - blendAt4)).toBeLessThan(0.02)
    expect(s.t).toBeLessThan(t4)
    run(s, 'garden', 5)
    expect(s.from).toBe('garden')
    expect(s.blend).toBe(0)
    expect(s.transitioning).toBe(false)
  })

  it('the wave starts at the feet, then races beyond the fog', () => {
    expect(waveRadiusAt(0)).toBeLessThan(0)
    expect(waveRadiusAt(TRANSITION.waveStart)).toBeLessThan(0)
    expect(waveRadiusAt(TRANSITION.waveStart + 0.5)).toBeLessThan(40)
    expect(waveRadiusAt(TRANSITION.waveEnd)).toBeGreaterThanOrEqual(2600)
    let prev = -Infinity
    for (let t = 0; t <= TRANSITION.duration; t += 0.05) {
      const r = waveRadiusAt(t)
      expect(r).toBeGreaterThanOrEqual(prev)
      prev = r
    }
  })

  it('reduced effects removes the lens transients', () => {
    const s = createWorldState()
    for (let t = 0; t <= TRANSITION.duration; t += 0.1) {
      evaluateTransition('garden', t, true, s)
      expect(s.distortion).toBe(0)
      expect(s.aberration).toBe(0)
    }
    evaluateTransition('garden', TRANSITION.waveStart + 0.25, false, s)
    expect(s.aberration).toBeGreaterThan(0.5)
  })

  it('a pinned timeline holds still and settleWorld clears everything', () => {
    const s = createWorldState()
    s.pinned = 4.2
    stepWorld(s, 'garden', DT, 5, 6)
    const b = s.blend
    run(s, 'garden', 1)
    expect(s.blend).toBe(b)
    expect(s.t).toBeCloseTo(4.2, 6)
    settleWorld('garden', s)
    expect(s.blend).toBe(0)
    expect(s.wave.radius).toBeGreaterThan(1e6)
  })
})

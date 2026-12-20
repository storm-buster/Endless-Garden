import { describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three'
import { dutyFactor, footCycle, solveTwoBone, Spring, strideLength, type FootSample } from '../../src/systems/character/animation/animMath'
import { createRig } from '../../src/systems/character/rig'
import { createAnimator } from '../../src/systems/character/animation'
import { characterState } from '../../src/systems/character/characterState'

describe('character animation helpers', () => {
  it('critically damped spring settles without overshoot', () => {
    const s = new Spring(0)
    let max = 0
    for (let i = 0; i < 120; i++) max = Math.max(max, s.update(1, 10, 1 / 60))
    expect(s.x).toBeGreaterThan(0.99)
    expect(max).toBeLessThanOrEqual(1.0001)
  })

  it('stance foot moves back at exactly the body speed (no sliding)', () => {
    for (const speed of [1.5, 4.3, 7.2]) {
      const stride = strideLength(speed)
      const duty = dutyFactor(speed)
      const travel = duty * stride
      const out: FootSample = { stance: true, s: 0, u: 0, lift: 0 }
      const dp = 0.01
      footCycle(0.1 * duty, duty, 0.45, out)
      const u0 = out.u
      footCycle(0.1 * duty + dp, duty, 0.45, out)
      const du = out.u - u0
      // foot z = u * travel / 2 ; phase advances speed / stride per second
      const footSpeed = ((du * travel) / 2 / dp) * (speed / stride)
      expect(footSpeed).toBeCloseTo(speed, 3)
    }
  })

  it('two-bone IK reaches a reachable target', () => {
    const a = new Vector3(0, 1, 0)
    const b = new Vector3(0, 0.55, -0.01)
    const c = new Vector3(0, 0.1, 0)
    const t = new Vector3(0.05, 0.3, -0.25)
    const ra = new Quaternion()
    const rb = new Quaternion()
    solveTwoBone(a, b, c, t, new Vector3(0, 0, -1), ra, rb)
    const bc = c.clone().sub(b).applyQuaternion(rb)
    const c1 = b.clone().sub(a).add(bc).applyQuaternion(ra).add(a)
    expect(c1.distanceTo(t)).toBeLessThan(1e-4)
    // knee bends forward (toward the pole)
    const b1 = b.clone().sub(a).applyQuaternion(ra).add(a)
    expect(b1.z).toBeLessThan(Math.min(a.z, t.z))
  })

  it('animator produces finite poses for every gait', () => {
    const rig = createRig('male')
    const anim = createAnimator(rig)
    characterState.gender = 'male'
    let time = 0
    for (const speed of [0, 1.5, 4.3, 7.2, 0]) {
      characterState.speed = speed
      characterState.moveInput = speed > 0 ? 1 : 0
      for (let i = 0; i < 90; i++) {
        time += 1 / 60
        anim.update(1 / 60, time)
      }
      for (const b of rig.list) {
        expect(Number.isFinite(b.quaternion.x + b.quaternion.y + b.quaternion.z + b.quaternion.w)).toBe(true)
        expect(Number.isFinite(b.position.x + b.position.y + b.position.z)).toBe(true)
      }
      expect(Number.isFinite(characterState.leftFoot.x + characterState.rightFoot.y + characterState.handR.z)).toBe(true)
    }
    anim.dispose()
  })
})

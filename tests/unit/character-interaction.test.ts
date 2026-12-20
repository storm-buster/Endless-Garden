import { describe, expect, it } from 'vitest'
import { Vector3, Vector4 } from 'three'
import { PushField, RIPPLE_PERIOD, RIPPLE_SPEED, TRAIL_DECAY, rippleAmplitude, type PushInput } from '../../src/systems/character/interaction/pushField'
import { CH_PUSH_SLOTS } from '../../src/systems/character/interaction/interactionUniforms'
import { charAvoid } from '../../src/systems/character/interaction/avoid'

function input(over: Partial<PushInput> = {}): PushInput {
  return {
    active: true, x: 0, y: 0, z: 0, groundHeight: 0, speed: 0, grounded: true,
    leftX: -0.1, leftY: 0.05, leftZ: 0, rightX: 0.1, rightY: 0.05, rightZ: 0, leftPlanted: true, rightPlanted: true, inverted: 0,
    ...over,
  }
}

function uniforms() {
  return {
    slots: Array.from({ length: CH_PUSH_SLOTS }, () => new Vector4()),
    bound: new Vector4(),
    ripple: new Vector4(),
  }
}

describe('character vegetation push field', () => {
  it('is exactly zero while the character is hidden (garden unchanged)', () => {
    const f = new PushField()
    const u = uniforms()
    for (let i = 0; i < 10; i++) f.update(0.05, input({ active: false, speed: 5 }), u.slots, u.bound, u.ripple)
    expect(u.bound.w).toBe(0)
    expect(u.ripple.w).toBe(0)
    for (const s of u.slots) expect(s.w).toBe(0)
  })

  it('pushes around the body and the feet once visible, bound covers every source', () => {
    const f = new PushField()
    const u = uniforms()
    for (let i = 0; i < 10; i++) f.update(0.05, input(), u.slots, u.bound, u.ripple)
    expect(u.bound.w).toBe(1)
    expect(u.slots[0].w).toBeGreaterThan(0.3)
    expect(u.slots[1].w).toBeGreaterThan(0.5)
    expect(u.slots[2].w).toBeGreaterThan(0.5)
    for (const s of u.slots) if (s.w > 0) expect(Math.hypot(s.x - u.bound.x, s.y - u.bound.y) + s.z).toBeLessThanOrEqual(u.bound.z)
  })

  it('fades to zero within ~0.3 s when the character disappears', () => {
    const f = new PushField()
    const u = uniforms()
    for (let i = 0; i < 10; i++) f.update(0.05, input(), u.slots, u.bound, u.ripple)
    for (let i = 0; i < 6; i++) f.update(0.05, input({ active: false }), u.slots, u.bound, u.ripple)
    expect(u.bound.w).toBe(0)
  })

  it('footprints recover gradually (trail decay)', () => {
    const f = new PushField()
    const u = uniforms()
    for (let i = 0; i < 10; i++) f.update(0.05, input(), u.slots, u.bound, u.ripple)
    f.footprint(1, 0, 1, 0.3)
    f.update(0.1, input(), u.slots, u.bound, u.ripple)
    const s = u.slots.slice(3).find((v) => v.x === 1)
    expect(s).toBeDefined()
    expect(s!.w).toBeCloseTo(Math.exp(-0.1 / TRAIL_DECAY), 3)
    for (let i = 0; i < 100; i++) f.update(0.05, input(), u.slots, u.bound, u.ripple)
    expect(u.slots.slice(3).every((v) => v.w < 0.01)).toBe(true)
  })

  it('ignores implausible feet (animator not writing them yet)', () => {
    const f = new PushField()
    const u = uniforms()
    for (let i = 0; i < 10; i++) f.update(0.05, input({ x: 50, z: 50 }), u.slots, u.bound, u.ripple)
    expect(u.slots[1].w).toBe(0)
    expect(u.slots[2].w).toBe(0)
  })

  it('starts a travelling ripple only while running', () => {
    const f = new PushField()
    const u = uniforms()
    for (let i = 0; i < 20; i++) f.update(0.05, input({ speed: 1 }), u.slots, u.bound, u.ripple)
    expect(u.ripple.w).toBe(0)
    let seen = 0
    for (let i = 0; i < 20; i++) {
      f.update(0.05, input({ speed: 6 }), u.slots, u.bound, u.ripple)
      seen = Math.max(seen, u.ripple.w)
    }
    expect(seen).toBeGreaterThan(0.05)
    expect(rippleAmplitude(1, 0)).toBe(0)
    expect(rippleAmplitude(1, 1.2)).toBeGreaterThan(0.5)
    expect(rippleAmplitude(1, RIPPLE_SPEED * RIPPLE_PERIOD)).toBe(0)
  })
})

describe('character presence avoidance (CPU twin of egCharAvoid)', () => {
  it('pushes nearby points away and leaves far points untouched', () => {
    const src = new Vector4(0, 1, 0, 1)
    const near = new Vector3(0.5, 1, 0)
    charAvoid(near, src, 2.4, 1.3)
    expect(near.x).toBeGreaterThan(0.5)
    const far = new Vector3(3, 1, 0)
    charAvoid(far, src, 2.4, 1.3)
    expect(far.x).toBe(3)
    const off = new Vector3(0.5, 1, 0)
    charAvoid(off, new Vector4(0, 1, 0, 0), 2.4, 1.3)
    expect(off.x).toBe(0.5)
  })
})

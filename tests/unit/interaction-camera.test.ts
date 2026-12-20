import { describe, expect, it } from 'vitest'
import { terrainHeight } from '../../src/systems/terrain/heightField'
import { WALK, createWalkState, stepWalk, wishVelocity, type WalkInput } from '../../src/components/controls/walk'
import { angleDelta, dampAngle, wrapAngle, yawOf } from '../../src/components/controls/angles'
import { terrainRayDistance } from '../../src/components/controls/focus'
import { CameraController, verticalFovFor, type ControllerInput } from '../../src/components/controls/cameraController'
import { readMoveIntent, inputState, releaseAllKeys } from '../../src/systems/input/inputState'
import { stickResponse } from '../../src/systems/input/pointer'
import { controlOwnsKey, moveActionFor, shortcutFor } from '../../src/systems/input/keys'
import { computeEnvironment, createEnvironmentState } from '../../src/systems/lighting/environment'

const EYE = 1.55
const idle: WalkInput = { moveX: 0, moveY: 0, run: false, jumpPressed: false, jumpHeld: false, yaw: 0 }

function walkFor(seconds: number, input: WalkInput, s = createWalkState(0, terrainHeight(0, 0) + EYE, 0, EYE)) {
  const dt = 1 / 60
  for (let t = 0; t < seconds; t += dt) stepWalk(s, input, dt, terrainHeight)
  return s
}

describe('angles', () => {
  it('wraps and finds the shortest arc', () => {
    expect(Math.abs(wrapAngle(3 * Math.PI))).toBeCloseTo(Math.PI, 6)
    expect(wrapAngle(2 * Math.PI + 0.5)).toBeCloseTo(0.5, 6)
    expect(angleDelta(3.1, -3.1)).toBeCloseTo(2 * Math.PI - 6.2, 6)
    expect(dampAngle(3.1, -3.1, 1000, 1)).toBeCloseTo(3.1 + (2 * Math.PI - 6.2), 4)
  })

  it('follows the yaw convention (0 → -Z, +90° → -X)', () => {
    expect(yawOf(0, -1)).toBeCloseTo(0, 6)
    expect(yawOf(-1, 0)).toBeCloseTo(Math.PI / 2, 6)
    const out: [number, number] = [0, 0]
    wishVelocity(0, 1, false, Math.PI / 2, out) // forward while facing west
    expect(out[0]).toBeCloseTo(-WALK.walkSpeed, 6)
    expect(out[1]).toBeCloseTo(0, 6)
    wishVelocity(1, 0, false, 0, out) // strafe right while facing north → east
    expect(out[0]).toBeCloseTo(WALK.walkSpeed, 6)
  })
})

describe('explore walking', () => {
  it('accelerates smoothly to walking and running speed, then glides to rest', () => {
    const s = walkFor(0.15, { ...idle, moveY: 1 })
    const early = Math.hypot(s.vx, s.vz)
    expect(early).toBeGreaterThan(0.3)
    expect(early).toBeLessThan(WALK.walkSpeed * 0.8) // eased, not instant
    walkFor(2, { ...idle, moveY: 1 }, s)
    expect(Math.hypot(s.vx, s.vz)).toBeCloseTo(WALK.walkSpeed, 1)
    walkFor(2, { ...idle, moveY: 1, run: true }, s)
    expect(Math.hypot(s.vx, s.vz)).toBeCloseTo(WALK.runSpeed, 1)
    walkFor(0.2, idle, s)
    expect(Math.hypot(s.vx, s.vz)).toBeGreaterThan(1) // glides, doesn't stop dead
    walkFor(3, idle, s)
    expect(Math.hypot(s.vx, s.vz)).toBe(0)
  })

  it('never moves faster diagonally', () => {
    const out = { x: 0, y: 0, run: false }
    releaseAllKeys(inputState)
    inputState.forward = true
    inputState.right = true
    readMoveIntent(inputState, out)
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(1, 6)
    releaseAllKeys(inputState)
  })

  it('stays on the terrain at eye height and never sinks below the clearance', () => {
    const s = createWalkState(0, terrainHeight(0, 0) + EYE, 0, EYE)
    const dt = 1 / 60
    let worstBelow = Infinity
    for (let i = 0; i < 60 * 90; i++) {
      const yaw = Math.sin(i * 0.003) * 3
      stepWalk(s, { ...idle, moveY: 1, run: true, yaw }, dt, terrainHeight)
      const h = s.y - terrainHeight(s.x, s.z)
      worstBelow = Math.min(worstBelow, h)
      if (i > 120) expect(Math.abs(h - EYE)).toBeLessThan(0.45)
    }
    expect(worstBelow).toBeGreaterThanOrEqual(WALK.minClearance)
  })

  it('jumps gently, floats higher while held, and lands back on the ground', () => {
    const tap = createWalkState(0, terrainHeight(0, 0) + EYE, 0, EYE)
    const held = createWalkState(0, terrainHeight(0, 0) + EYE, 0, EYE)
    const dt = 1 / 120
    let apexTap = 0
    let apexHeld = 0
    for (let i = 0; i < 400; i++) {
      stepWalk(tap, { ...idle, jumpPressed: i === 0, jumpHeld: i < 10 }, dt, terrainHeight)
      stepWalk(held, { ...idle, jumpPressed: i === 0, jumpHeld: true }, dt, terrainHeight)
      apexTap = Math.max(apexTap, tap.y - tap.ground - EYE)
      apexHeld = Math.max(apexHeld, held.y - held.ground - EYE)
    }
    expect(apexTap).toBeGreaterThan(0.5)
    expect(apexTap).toBeLessThan(1.0)
    expect(apexHeld).toBeGreaterThan(apexTap + 0.2)
    expect(apexHeld).toBeLessThan(1.6)
    expect(tap.airborne).toBe(false)
    expect(held.airborne).toBe(false)
    expect(Math.abs(held.y - held.ground - EYE)).toBeLessThan(0.05)
  })
})

describe('focus ray', () => {
  it('hits flat ground at the analytic distance and escapes upward', () => {
    const flat = () => 0
    const d = terrainRayDistance(flat, 0, 1.5, 0, 0, -Math.sin(0.1), -Math.cos(0.1))
    expect(d).toBeCloseTo(1.5 / Math.sin(0.1), 0)
    expect(terrainRayDistance(flat, 0, 1.5, 0, 0, 0.5, -0.86)).toBe(140)
  })
})

describe('camera controller', () => {
  const env = createEnvironmentState()
  const none: ControllerInput = { moveX: 0, moveY: 0, run: false, jumpPressed: false, jumpHeld: false, lookYaw: 0, lookPitch: 0 }
  const settings = { headBob: true, aspect: 16 / 9 }

  it('does not move without input (deterministic captures)', () => {
    computeEnvironment(18.6, env)
    const c = new CameraController(0, 0, 1.2, -0.03, EYE, terrainHeight)
    const start = { x: c.walk.x, y: c.walk.y, z: c.walk.z }
    for (let i = 0; i < 300; i++) c.update(1 / 60, none, env, settings, terrainHeight)
    expect(c.pose.x).toBeCloseTo(start.x, 6)
    expect(c.pose.z).toBeCloseTo(start.z, 6)
    expect(c.pose.y).toBeCloseTo(start.y, 3)
    expect(c.pose.yaw).toBeCloseTo(1.2, 6)
  })

  it('switches modes without jumps and never clips the terrain', () => {
    computeEnvironment(18.7, env)
    const c = new CameraController(0, 0, 1.2, 0, EYE, terrainHeight, 3)
    const dt = 1 / 60
    let prev = { ...c.pose }
    let worstStep = 0
    let worstYawStep = 0
    let minClear = Infinity
    for (let i = 0; i < 60 * 240; i++) {
      if (i === 60) c.setMode('cinematic')
      if (i === 60 * 150) c.setMode('explore')
      c.update(dt, none, env, settings, terrainHeight)
      if (i > 0) {
        worstStep = Math.max(worstStep, Math.hypot(c.pose.x - prev.x, c.pose.y - prev.y, c.pose.z - prev.z))
        worstYawStep = Math.max(worstYawStep, Math.abs(angleDelta(prev.yaw, c.pose.yaw)))
      }
      minClear = Math.min(minClear, c.pose.y - terrainHeight(c.pose.x, c.pose.z))
      prev = { ...c.pose }
    }
    expect(worstStep).toBeLessThan(0.1) // < 6 m/s at 60 fps
    expect(worstYawStep).toBeLessThan(0.02) // < 1.2 rad/s
    expect(minClear).toBeGreaterThan(0.3)
    // back in explore: settles at eye height and comes to rest
    expect(Math.abs(c.pose.y - terrainHeight(c.pose.x, c.pose.z) - EYE)).toBeLessThan(0.1)
    expect(c.pose.speed).toBeLessThan(0.05)
  })

  it('teleports instantly and resets motion', () => {
    const c = new CameraController(0, 0, 0, 0, EYE, terrainHeight)
    c.setMode('cinematic')
    for (let i = 0; i < 600; i++) c.update(1 / 60, none, env, settings, terrainHeight)
    c.teleport(500, -300, terrainHeight, 0.5, 0)
    expect(c.walk.x).toBe(500)
    expect(c.walk.vx).toBe(0)
    c.update(1 / 60, none, env, settings, terrainHeight)
    expect(Math.hypot(c.pose.x - 500, c.pose.z + 300)).toBeLessThan(0.1)
  })

  it('widens the vertical field of view on portrait screens only', () => {
    expect(verticalFovFor(16 / 9, 60)).toBe(60)
    const portrait = verticalFovFor(390 / 844, 60)
    expect(portrait).toBeGreaterThan(70)
    expect(portrait).toBeLessThanOrEqual(80)
  })
})

describe('input mapping', () => {
  it('maps movement keys by physical code and shortcuts by printed key', () => {
    expect(moveActionFor('KeyW')).toBe('forward')
    expect(moveActionFor('ArrowLeft')).toBe('left')
    expect(moveActionFor('Space')).toBe('jump')
    expect(shortcutFor('K', 'KeyK')).toBe('cinematic')
    expect(shortcutFor('u', 'KeyU')).toBe('toggleUi')
    expect(shortcutFor('c', 'KeyC')).toBe('character')
    expect(shortcutFor('C', 'KeyC')).toBe('character')
    expect(shortcutFor('v', 'KeyV')).toBe('view')
    expect(shortcutFor('h', 'KeyH')).toBe('sword')
    expect(shortcutFor('Unidentified', 'KeyK')).toBe('cinematic')
    expect(shortcutFor('f', 'KeyF')).toBe('fullscreen')
    expect(shortcutFor('i', 'KeyI')).toBe('world')
    expect(shortcutFor('I', 'KeyI')).toBe('world')
    expect(shortcutFor('Unidentified', 'KeyI')).toBe('world')
    expect(shortcutFor('x', 'KeyX')).toBeUndefined()
  })

  it('lets focused controls keep only the keys they need', () => {
    const slider = { tag: 'DIV', role: 'slider' }
    const button = { tag: 'BUTTON' }
    const range = { tag: 'INPUT', type: 'range' }
    expect(controlOwnsKey(slider, 'ArrowLeft')).toBe(true)
    expect(controlOwnsKey(slider, 'KeyW')).toBe(false)
    expect(controlOwnsKey(button, 'Space')).toBe(true)
    expect(controlOwnsKey(button, 'KeyW')).toBe(false)
    expect(controlOwnsKey(range, 'ArrowUp')).toBe(true)
    expect(controlOwnsKey(range, 'KeyC')).toBe(false)
    expect(controlOwnsKey(null, 'Space')).toBe(false)
  })

  it('shapes the virtual joystick with a dead zone and a run zone', () => {
    expect(stickResponse(3, 0, 56).x).toBe(0)
    const half = stickResponse(0, -40, 56)
    expect(half.y).toBeGreaterThan(0.3)
    expect(half.y).toBeLessThan(0.8)
    expect(half.run).toBe(false)
    const full = stickResponse(0, -100, 56)
    expect(full.y).toBeCloseTo(1, 6)
    expect(full.run).toBe(true)
  })
})

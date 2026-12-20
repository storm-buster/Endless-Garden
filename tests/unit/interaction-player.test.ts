import { describe, expect, it } from 'vitest'
import { terrainHeight } from '../../src/systems/terrain/heightField'
import { angleDelta } from '../../src/components/controls/angles'
import { ORBIT, PLAYER, PlayerController, createPlayerInput, type PlayerInput } from '../../src/components/controls/playerController'

/** Third-person player controller: body physics and the orbit camera. */
const dt = 1 / 60
const aspect = 16 / 9

function run(p: PlayerController, input: PlayerInput, seconds: number, height = terrainHeight, each?: () => void): void {
  for (let i = 0; i < Math.round(seconds / dt); i++) {
    p.update(dt, input, height, aspect)
    input.jumpPressed = false
    input.lookYaw = input.lookPitch = input.zoom = 0
    each?.()
  }
}

describe('player body', () => {
  it('stands still without input (deterministic captures)', () => {
    const p = new PlayerController()
    p.place(40, -20, 0.7, terrainHeight)
    const x = p.x
    const z = p.z
    run(p, createPlayerInput(), 3)
    expect(p.x).toBe(x)
    expect(p.z).toBe(z)
    expect(p.gait).toBe('idle')
    expect(p.idleTime).toBeGreaterThan(2.9)
    expect(p.y).toBeCloseTo(terrainHeight(x, z), 5)
  })

  it('walks, runs and builds into a sprint, relative to the camera yaw', () => {
    const flat = () => 0
    const p = new PlayerController()
    p.place(0, 0, 0, flat, Math.PI / 2) // camera looks toward -X
    const input = createPlayerInput()
    input.moveY = 1
    run(p, input, 2.5, flat)
    expect(p.speed).toBeGreaterThan(PLAYER.walkSpeed * 0.95)
    expect(p.speed).toBeLessThan(PLAYER.walkSpeed * 1.05)
    expect(p.vx).toBeLessThan(0) // moving toward -X like the camera
    expect(Math.abs(angleDelta(p.heading, Math.PI / 2))).toBeLessThan(0.05) // turned smoothly toward it
    expect(p.gait).toBe('walk')
    input.run = true
    run(p, input, 1.0, flat)
    expect(p.sprinting).toBe(false)
    expect(p.speed).toBeGreaterThan(PLAYER.runSpeed * 0.9)
    run(p, input, 2.5, flat)
    expect(p.sprinting).toBe(true)
    expect(p.speed).toBeGreaterThan(PLAYER.sprintSpeed * 0.95)
    expect(p.gait).toBe('sprint')
    input.run = false
    input.moveY = 0
    run(p, input, 1.5, flat)
    expect(p.speed).toBeLessThan(0.05)
  })

  it('turns without snapping and slows a little in a strong turn', () => {
    const flat = () => 0
    const p = new PlayerController()
    p.place(0, 0, 0, flat, 0)
    const input = createPlayerInput()
    input.moveY = 1
    input.run = true
    run(p, input, 1.0, flat)
    const before = p.speed
    input.moveY = -1 // reverse
    let worst = 0
    let minSpeed = Infinity
    let prev = p.heading
    run(p, input, 0.5, flat, () => {
      worst = Math.max(worst, Math.abs(angleDelta(prev, p.heading)))
      minSpeed = Math.min(minSpeed, p.speed)
      prev = p.heading
    })
    expect(worst).toBeLessThan(PLAYER.turnRateWalk * dt * 1.01)
    expect(minSpeed).toBeLessThan(before * 0.85)
    run(p, input, 1.5, flat)
    expect(Math.abs(angleDelta(p.heading, Math.PI))).toBeLessThan(0.05)
  })

  it('jumps with gravity and lands with a strength', () => {
    const flat = () => 0
    const p = new PlayerController()
    p.place(0, 0, 0, flat)
    const input = createPlayerInput()
    input.jumpPressed = true
    p.update(dt, input, flat, aspect)
    expect(p.jumped).toBe(true)
    expect(p.grounded).toBe(false)
    input.jumpPressed = false
    let peak = 0
    let landed = -1
    for (let i = 0; i < 120 && landed < 0; i++) {
      p.update(dt, input, flat, aspect)
      peak = Math.max(peak, p.y)
      if (p.landed >= 0) landed = p.landed
    }
    expect(peak).toBeGreaterThan(0.6)
    expect(peak).toBeLessThan(1.2)
    expect(landed).toBeGreaterThan(0.4)
    expect(p.grounded).toBe(true)
    expect(p.y).toBe(0)
  })

  it('is a little heavier in the Inverted World', () => {
    const flat = () => 0
    const light = new PlayerController()
    const heavy = new PlayerController()
    light.place(0, 0, 0, flat)
    heavy.place(0, 0, 0, flat)
    heavy.heavy = 1
    const input = createPlayerInput()
    input.moveY = 1
    run(light, input, 0.4, flat)
    run(heavy, input, 0.4, flat)
    expect(heavy.speed).toBeLessThan(light.speed)
    run(light, input, 3, flat)
    run(heavy, input, 3, flat)
    expect(heavy.speed).toBeLessThan(light.speed)
  })
})

describe('orbit camera', () => {
  it('starts behind and above the character, looking slightly down at it', () => {
    const flat = () => 0
    const p = new PlayerController()
    p.place(0, 0, 0, flat) // faces -Z, camera behind at +Z
    const pose = p.pose
    expect(pose.z).toBeGreaterThan(2.8)
    expect(pose.y).toBeGreaterThan(ORBIT.lookHeight)
    expect(pose.pitch).toBeLessThan(0)
    expect(Math.hypot(pose.x, pose.y - ORBIT.lookHeight, pose.z)).toBeCloseTo(ORBIT.distance, 3)
    expect(p.bodyVisible).toBe(true)
  })

  it('orbits freely around to the front without turning the character', () => {
    const flat = () => 0
    const p = new PlayerController()
    p.place(0, 0, 0, flat)
    const input = createPlayerInput()
    input.lookYaw = Math.PI
    run(p, input, 1.5, flat)
    expect(p.heading).toBe(0)
    expect(p.pose.z).toBeLessThan(-2.8) // in front of the character (it faces -Z)
  })

  it('zooms with the wheel within limits', () => {
    const flat = () => 0
    const p = new PlayerController()
    p.place(0, 0, 0, flat)
    const input = createPlayerInput()
    input.zoom = 40
    run(p, input, 2, flat)
    expect(p.distance).toBeCloseTo(ORBIT.maxDistance, 1)
    input.zoom = -80
    run(p, input, 2, flat)
    expect(p.distance).toBeCloseTo(ORBIT.minDistance, 1)
  })

  it('never goes below the terrain and pulls in against a slope', () => {
    // a steep wall behind the character
    const wall = (_x: number, z: number) => (z > 1.5 ? (z - 1.5) * 3 : 0)
    const p = new PlayerController()
    p.place(0, 0, 0, wall)
    expect(p.boom).toBeLessThan(ORBIT.distance)
    expect(p.pose.y).toBeGreaterThan(wall(p.pose.x, p.pose.z) + 0.2)
    // looking up from low: camera stays above the ground everywhere on the real terrain
    const q = new PlayerController()
    q.place(120, -40, 0.3, terrainHeight)
    const input = createPlayerInput()
    input.moveY = 1
    input.run = true
    let minClear = Infinity
    run(q, input, 8, terrainHeight, () => {
      input.lookPitch = 0.02
      input.lookYaw = 0.01
      minClear = Math.min(minClear, q.pose.y - terrainHeight(q.pose.x, q.pose.z))
    })
    expect(minClear).toBeGreaterThan(0.2)
  })

  it('follows smoothly while running (no jumps between frames)', () => {
    const p = new PlayerController()
    p.place(300, 80, 1.0, terrainHeight)
    const input = createPlayerInput()
    input.moveY = 1
    input.moveX = 0.4
    input.run = true
    let prev = { ...p.pose }
    let worst = 0
    run(p, input, 6, terrainHeight, () => {
      worst = Math.max(worst, Math.hypot(p.pose.x - prev.x, p.pose.y - prev.y, p.pose.z - prev.z))
      prev = { ...p.pose }
    })
    expect(worst).toBeLessThan(0.2) // < 12 m/s at 60 fps
  })
})

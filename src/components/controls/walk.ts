import { damp, smoothstep } from '../../utils/math'

/**
 * Explore-mode body physics (pure, unit-tested): acceleration and damping toward the
 * wished velocity, terrain following with a look-ahead sample on slopes, a gentle
 * jump (holding the key floats a little higher), soft landings and the head bob.
 */
export type HeightFn = (x: number, z: number) => number

export const WALK = {
  walkSpeed: 2.2,
  runSpeed: 6.0,
  /** damping rates (1/s) when speeding up / slowing down */
  accel: 5.5,
  decel: 3.6,
  /** seconds of velocity used to sample the ground ahead */
  lookAhead: 0.4,
  /** vertical follow rate on the ground (1/s) */
  groundFollow: 9,
  minClearance: 0.3,
  jumpVelocity: 3.6,
  gravity: 9.0,
  /** gravity while rising with the jump key held: a slow, dreamy rise */
  floatGravity: 5.2,
} as const

export interface WalkState {
  x: number
  y: number
  z: number
  vx: number
  vz: number
  vy: number
  airborne: boolean
  /** terrain height under the camera */
  ground: number
  /** eye height above the ground (WORLD.eyeHeight; a startup override may hover higher) */
  eye: number
  bobPhase: number
  bobAmount: number
  /** landing dip spring (metres, ≤ 0) and its velocity */
  dip: number
  dipVel: number
}

export function createWalkState(x: number, y: number, z: number, eye: number): WalkState {
  return { x, y, z, vx: 0, vz: 0, vy: 0, airborne: false, ground: y - eye, eye, bobPhase: 0, bobAmount: 0, dip: 0, dipVel: 0 }
}

export interface WalkInput {
  /** strafe (+ right) and forward (+ forward), magnitude ≤ 1 */
  moveX: number
  moveY: number
  run: boolean
  jumpPressed: boolean
  jumpHeld: boolean
  /** camera yaw (radians) */
  yaw: number
}

/** World-space wished velocity for a move intent and yaw. */
export function wishVelocity(moveX: number, moveY: number, run: boolean, yaw: number, out: [number, number]): [number, number] {
  const speed = run ? WALK.runSpeed : WALK.walkSpeed
  const s = Math.sin(yaw)
  const c = Math.cos(yaw)
  // forward = (-sin, -cos), right = (cos, -sin)
  out[0] = (-s * moveY + c * moveX) * speed
  out[1] = (-c * moveY - s * moveX) * speed
  return out
}

const _wish: [number, number] = [0, 0]

/** Horizontal velocity update toward a wished velocity (accelerating or gliding to rest). */
export function stepVelocity(state: WalkState, wishX: number, wishZ: number, dt: number, rateScale = 1): void {
  const cur = Math.hypot(state.vx, state.vz)
  const want = Math.hypot(wishX, wishZ)
  const lambda = (want > cur + 1e-3 ? WALK.accel : WALK.decel) * rateScale
  state.vx = damp(state.vx, wishX, lambda, dt)
  state.vz = damp(state.vz, wishZ, lambda, dt)
  if (want === 0 && Math.hypot(state.vx, state.vz) < 0.004) state.vx = state.vz = 0
}

/** Ground height the eye should follow: never lower than below the feet, raised early uphill. */
export function groundTarget(height: HeightFn, x: number, z: number, vx: number, vz: number): number {
  const g = height(x, z)
  const ahead = height(x + vx * WALK.lookAhead, z + vz * WALK.lookAhead)
  return Math.max(g, g + (ahead - g) * 0.6)
}

/** Advances the explore body by dt seconds. */
export function stepWalk(state: WalkState, input: WalkInput, dt: number, height: HeightFn): WalkState {
  wishVelocity(input.moveX, input.moveY, input.run, input.yaw, _wish)
  stepVelocity(state, _wish[0], _wish[1], dt)
  state.x += state.vx * dt
  state.z += state.vz * dt
  stepWalkVertical(state, input.jumpPressed, input.jumpHeld, dt, height)
  stepDip(state, dt)
  stepBob(state, dt, 1)
  return state
}

/** Vertical part of the explore body: ground following, jump, gravity, landing, floor. */
export function stepWalkVertical(state: WalkState, jumpPressed: boolean, jumpHeld: boolean, dt: number, height: HeightFn): void {
  state.ground = height(state.x, state.z)
  const g = groundTarget(height, state.x, state.z, state.vx, state.vz)
  const rest = g + state.eye
  const input = { jumpPressed, jumpHeld }

  if (!state.airborne && input.jumpPressed) {
    state.airborne = true
    state.vy = WALK.jumpVelocity
  }

  if (state.airborne) {
    const gravity = input.jumpHeld && state.vy > 0 ? WALK.floatGravity : WALK.gravity
    state.vy -= gravity * dt
    state.y += state.vy * dt
    const floor = state.ground + state.eye
    if (state.vy <= 0 && state.y <= floor) {
      // soft landing: a small dip that springs back
      state.dipVel += Math.max(-1.2, state.vy * 0.35)
      state.y = floor
      state.vy = 0
      state.airborne = false
    }
  } else {
    state.y = damp(state.y, rest, WALK.groundFollow, dt)
  }

  state.y = Math.max(state.y, state.ground + WALK.minClearance)
}

/** Critically damped spring returning the landing dip to zero. */
export function stepDip(state: WalkState, dt: number): void {
  const k = 60
  const c = 2 * Math.sqrt(k)
  const acc = -k * state.dip - c * state.dipVel
  state.dipVel += acc * dt
  state.dip += state.dipVel * dt
  if (state.dip > 0) {
    state.dip = 0
    if (state.dipVel > 0) state.dipVel = 0
  }
  state.dip = Math.max(state.dip, -0.12)
}

/** Head-bob phase/amount; `enabled` 0..1 scales it (setting toggle, cinematic blend). */
export function stepBob(state: WalkState, dt: number, enabled: number): void {
  const speed = Math.hypot(state.vx, state.vz)
  const target = state.airborne ? 0 : smoothstep(0.25, 2.0, speed) * enabled
  state.bobAmount = damp(state.bobAmount, target, 4, dt)
  // a stride gets longer when running: ~2.4 steps/s walking, ~3.3 steps/s running
  const stepLength = 0.9 + 0.9 * smoothstep(2.2, 6, speed)
  state.bobPhase = (state.bobPhase + (Math.PI * speed * dt) / stepLength) % (Math.PI * 2000)
}

export interface BobOffset {
  /** metres, added to the eye height */
  y: number
  /** metres, along the camera's right vector */
  side: number
  /** radians */
  roll: number
  pitch: number
}

/** Bob offsets for the current phase (vertical once per step, sway once per stride). */
export function bobOffset(state: WalkState, out: BobOffset): BobOffset {
  const speed = Math.hypot(state.vx, state.vz)
  const run = smoothstep(2.2, 6, speed)
  const a = state.bobAmount
  const p = state.bobPhase
  out.y = -a * (0.03 + 0.018 * run) * 0.5 * (1 - Math.cos(2 * p))
  out.side = a * (0.018 + 0.006 * run) * Math.sin(p)
  out.roll = a * 0.0035 * Math.sin(p)
  out.pitch = a * 0.0025 * Math.sin(2 * p + 0.6)
  return out
}

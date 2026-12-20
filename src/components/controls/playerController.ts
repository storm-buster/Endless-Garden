import { clamp, damp, lerp, smoothstep } from '../../utils/math'
import { angleDelta, dampAngle, wrapAngle, yawOf } from './angles'
import { verticalFovFor, type CameraPoseOut } from './cameraController'
import type { HeightFn } from './walk'
import type { Gait } from '../../systems/character/characterState'

/**
 * Third-person player controller (framework-free, unit-tested): the character's body
 * physics and the orbit camera that follows it.
 *
 * Body: W A S D relative to the camera yaw. The body turns toward the wished direction
 * with a damped angular velocity (no snaps; sharp turns cost a little speed) and moves
 * along a blend of its facing and the wish, so direction changes carve short arcs.
 * Speed eases toward the gait target (walk / run, sprint after holding run), jumps use
 * gravity with a small take-off buffer and coyote time, and the feet follow the terrain.
 * `heavy` (Inverted World blend 0..1) lowers acceleration, jump and walking speed.
 *
 * Camera: orbits a look-at point above the feet (mouse; independent of the body's
 * facing), wheel zoom, velocity feed-forward follow, and terrain collision (the boom is
 * pulled in where the camera ray dips below the ground; the camera never sits under it).
 */
export const PLAYER = {
  walkSpeed: 1.9,
  runSpeed: 4.6,
  sprintSpeed: 7.0,
  /** seconds of held run (while moving) before the sprint builds */
  sprintAfter: 1.2,
  /** velocity damping rates (1/s) when speeding up / slowing down */
  accel: 4.2,
  decel: 5.0,
  /** fraction of the ground acceleration available in the air */
  airControl: 0.2,
  /** max turn rate (rad/s) at walk / at sprint */
  turnRateWalk: 9.5,
  turnRateSprint: 4.6,
  /** desired angular velocity per radian of heading error, and how fast it is reached */
  turnStiffness: 8,
  turnResponse: 14,
  /** speed lost in a strong turn (fraction) */
  turnSlowdown: 0.3,
  /** weight of the wished direction in the velocity direction (rest = current facing) */
  wishBias: 0.5,
  jumpVelocity: 4.1,
  gravity: 9.6,
  coyote: 0.12,
  jumpBuffer: 0.16,
  /** Inverted World: multipliers at full blend */
  heavyAccel: 0.75,
  heavyWalk: 0.88,
  heavyRun: 0.95,
  heavyGravity: 1.12,
  heavyJump: 0.94,
} as const

export const ORBIT = {
  distance: 3.4,
  minDistance: 1.2,
  maxDistance: 8,
  /** look-at height above the feet (m) */
  lookHeight: 1.35,
  /** head height used for the camera distance / hiding test */
  headHeight: 1.6,
  /** default pitch (negative looks down) */
  pitch: -0.2,
  pitchMin: -1.2,
  pitchMax: 0.6,
  lookRate: 18,
  zoomRate: 7,
  followRate: 9,
  followRateY: 6,
  airFollowRateY: 2.4,
  /** camera clearance above the terrain (m) */
  clearance: 0.3,
  collisionSamples: 12,
  /** boom pull-in / release rates (1/s) */
  pullInRate: 24,
  releaseRate: 3,
  /** nearest the boom may get to the look-at point */
  nearest: 0.2,
  /** body hidden when the camera is this close to the head */
  hideDistance: 0.5,
  zoomPerNotch: 0.12,
  baseFov: 60,
  sprintFovDelta: 4,
} as const

export interface PlayerInput {
  /** strafe (+ right) and forward (+ forward), magnitude <= 1 */
  moveX: number
  moveY: number
  run: boolean
  jumpPressed: boolean
  /** look rotation since the last step (radians) */
  lookYaw: number
  lookPitch: number
  /** wheel notches since the last step (+ = zoom out) */
  zoom: number
}

export function createPlayerInput(): PlayerInput {
  return { moveX: 0, moveY: 0, run: false, jumpPressed: false, lookYaw: 0, lookPitch: 0, zoom: 0 }
}

export class PlayerController {
  // ---- body (feet position) ----------------------------------------------------
  x = 0
  y = 0
  z = 0
  vx = 0
  vy = 0
  vz = 0
  heading = 0
  headingVelocity = 0
  grounded = true
  ground = 0
  airTime = 0
  idleTime = 0
  runHeld = 0
  sprinting = false
  moveInput = 0
  moveDirX = 0
  moveDirZ = -1
  gait: Gait = 'idle'
  /** Inverted World weight 0..1 */
  heavy = 0
  private coyote = 0
  private buffer = 0
  /** set by the last step: take-off happened / landing strength (-1 = none) */
  jumped = false
  landed = -1

  // ---- camera ------------------------------------------------------------------
  yaw = 0
  pitch: number = ORBIT.pitch
  targetYaw = 0
  targetPitch: number = ORBIT.pitch
  distance: number = ORBIT.distance
  targetDistance: number = ORBIT.distance
  boom: number = ORBIT.distance
  pivotX = 0
  pivotY = 0
  pivotZ = 0
  fov: number = ORBIT.baseFov
  /** camera to head distance (m) */
  headDistance: number = ORBIT.distance
  readonly pose: CameraPoseOut = {
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, fov: ORBIT.baseFov, focusDistance: 3.4, speed: 0, groundHeight: 0,
  }

  constructor(distance: number = ORBIT.distance) {
    this.distance = this.targetDistance = this.boom = clamp(distance, ORBIT.minDistance, ORBIT.maxDistance)
  }

  get speed(): number {
    return Math.hypot(this.vx, this.vz)
  }

  /** true when the body should be drawn (camera not inside / against it) */
  get bodyVisible(): boolean {
    return this.headDistance > ORBIT.hideDistance && this.boom > ORBIT.hideDistance + 0.05
  }

  /** Places the character (feet on the terrain, at rest) and snaps the camera behind it. */
  place(x: number, z: number, heading: number, height: HeightFn, camYaw = heading, camPitch: number = ORBIT.pitch, aspect = 16 / 9): void {
    this.x = x
    this.z = z
    this.ground = height(x, z)
    this.y = this.ground
    this.vx = this.vy = this.vz = 0
    this.heading = wrapAngle(heading)
    this.headingVelocity = 0
    this.grounded = true
    this.airTime = 0
    this.runHeld = 0
    this.sprinting = false
    this.coyote = this.buffer = 0
    this.jumped = false
    this.landed = -1
    this.moveDirX = -Math.sin(this.heading)
    this.moveDirZ = -Math.cos(this.heading)
    this.yaw = this.targetYaw = wrapAngle(camYaw)
    this.pitch = this.targetPitch = clamp(camPitch, ORBIT.pitchMin, ORBIT.pitchMax)
    this.snapCamera(height, aspect)
  }

  /** Hands over momentum (e.g. from the first-person walker). */
  setVelocity(vx: number, vz: number): void {
    this.vx = vx
    this.vz = vz
  }

  /** Camera straight to its rest pose (no smoothing). */
  snapCamera(height: HeightFn, aspect = 16 / 9): CameraPoseOut {
    this.pivotX = this.x
    this.pivotY = this.y + ORBIT.lookHeight
    this.pivotZ = this.z
    this.distance = this.targetDistance
    this.boom = this.collisionLimit(height)
    this.fov = verticalFovFor(aspect, ORBIT.baseFov)
    return this.solvePose(height)
  }

  /** One fixed step: body, then camera. */
  update(dt: number, input: PlayerInput, height: HeightFn, aspect: number): CameraPoseOut {
    this.stepBody(dt, input, height)
    return this.stepCamera(dt, input, height, aspect)
  }

  stepBody(dt: number, input: PlayerInput, height: HeightFn): void {
    const heavy = clamp(this.heavy, 0, 1)
    this.jumped = false
    this.landed = -1

    // wished direction relative to the camera yaw
    const mag = Math.min(1, Math.hypot(input.moveX, input.moveY))
    const s = Math.sin(this.yaw)
    const c = Math.cos(this.yaw)
    const dx = -s * input.moveY + c * input.moveX
    const dz = -c * input.moveY - s * input.moveX
    const dl = Math.hypot(dx, dz)
    this.moveInput = dl > 1e-4 ? mag : 0
    if (dl > 1e-4) {
      this.moveDirX = dx / dl
      this.moveDirZ = dz / dl
    }
    const moving = this.moveInput > 0

    // gait target: walk, run, sprint after holding run
    const running = input.run && this.moveInput > 0.3
    if (!running) this.runHeld = 0
    else if (this.grounded) this.runHeld += dt
    this.sprinting = running && this.runHeld >= PLAYER.sprintAfter
    const walk = PLAYER.walkSpeed * lerp(1, PLAYER.heavyWalk, heavy)
    const run = PLAYER.runSpeed * lerp(1, PLAYER.heavyRun, heavy)
    const sprint = PLAYER.sprintSpeed * lerp(1, PLAYER.heavyRun, heavy)
    let target = (running ? (this.sprinting ? sprint : run) : walk) * this.moveInput

    // turning: damped angular velocity toward the wished direction
    const speed = this.speed
    const fx = -Math.sin(this.heading)
    const fz = -Math.cos(this.heading)
    if (moving) {
      const err = angleDelta(this.heading, yawOf(this.moveDirX, this.moveDirZ))
      const maxRate = lerp(PLAYER.turnRateWalk, PLAYER.turnRateSprint, smoothstep(PLAYER.runSpeed, PLAYER.sprintSpeed, speed)) * (this.grounded ? 1 : 0.35)
      const want = clamp(err * PLAYER.turnStiffness, -maxRate, maxRate)
      this.headingVelocity = damp(this.headingVelocity, want, PLAYER.turnResponse, dt)
      target *= 1 - PLAYER.turnSlowdown * smoothstep(0.5, 2.4, Math.abs(err))
    } else {
      this.headingVelocity = damp(this.headingVelocity, 0, PLAYER.turnResponse, dt)
      if (Math.abs(this.headingVelocity) < 1e-3) this.headingVelocity = 0
    }
    this.heading = wrapAngle(this.heading + this.headingVelocity * dt)

    // horizontal velocity: along a blend of facing and wish (turns carve arcs)
    let wx = 0
    let wz = 0
    if (moving && target > 0) {
      const bx = this.moveDirX * PLAYER.wishBias + fx * (1 - PLAYER.wishBias)
      const bz = this.moveDirZ * PLAYER.wishBias + fz * (1 - PLAYER.wishBias)
      const bl = Math.hypot(bx, bz)
      if (bl > 1e-4) {
        wx = (bx / bl) * target
        wz = (bz / bl) * target
      }
    }
    const want = Math.hypot(wx, wz)
    const rate = (want > speed + 1e-3 ? PLAYER.accel : PLAYER.decel) * lerp(1, PLAYER.heavyAccel, heavy) * (this.grounded ? 1 : PLAYER.airControl)
    this.vx = damp(this.vx, wx, rate, dt)
    this.vz = damp(this.vz, wz, rate, dt)
    if (want === 0 && this.speed < 0.01) this.vx = this.vz = 0
    this.x += this.vx * dt
    this.z += this.vz * dt

    // vertical: jump (buffered, coyote time), gravity, landing, terrain following
    const g = height(this.x, this.z)
    this.ground = g
    this.buffer = input.jumpPressed ? PLAYER.jumpBuffer : Math.max(0, this.buffer - dt)
    this.coyote = this.grounded ? PLAYER.coyote : Math.max(0, this.coyote - dt)
    if (this.buffer > 0 && (this.grounded || this.coyote > 0) && this.vy <= 0.5) {
      this.vy = PLAYER.jumpVelocity * lerp(1, PLAYER.heavyJump, heavy) + 0.04 * this.speed
      this.grounded = false
      this.coyote = this.buffer = 0
      this.airTime = 0
      this.jumped = true
    }
    if (!this.grounded) {
      this.vy -= PLAYER.gravity * lerp(1, PLAYER.heavyGravity, heavy) * dt
      this.y += this.vy * dt
      this.airTime += dt
      if (this.vy <= 0 && this.y <= g) {
        const strength = -this.vy / 6
        this.landed = strength
        this.y = g
        this.vy = 0
        this.grounded = true
        this.airTime = 0
        // the legs absorb part of the momentum
        const keep = 1 - 0.16 * clamp(strength, 0, 1.5)
        this.vx *= keep
        this.vz *= keep
      }
    } else if (g < this.y - 0.35) {
      // the ground fell away (a drop): start falling
      this.grounded = false
      this.vy = 0
    } else {
      this.vy = clamp((g - this.y) / Math.max(dt, 1e-4), -8, 8)
      this.y = g
    }

    // idle clock + gait from the actual motion
    if (moving || input.jumpPressed || !this.grounded) this.idleTime = 0
    else this.idleTime += dt
    const sp = this.speed
    if (sp < 0.12 && !moving) this.gait = 'idle'
    else if (sp < 3.1) this.gait = 'walk'
    else if (sp < 5.6) this.gait = 'run'
    else this.gait = 'sprint'
  }

  stepCamera(dt: number, input: PlayerInput, height: HeightFn, aspect: number): CameraPoseOut {
    // orbit look (eased) and zoom
    this.targetYaw += input.lookYaw
    this.targetPitch = clamp(this.targetPitch + input.lookPitch, ORBIT.pitchMin, ORBIT.pitchMax)
    this.yaw = dampAngle(this.yaw, this.targetYaw, ORBIT.lookRate, dt)
    this.pitch = damp(this.pitch, this.targetPitch, ORBIT.lookRate, dt)
    if (Math.abs(this.yaw) > 64) {
      const wrapped = wrapAngle(this.yaw)
      this.targetYaw += wrapped - this.yaw
      this.yaw = wrapped
    }
    if (input.zoom !== 0) {
      this.targetDistance = clamp(this.targetDistance * Math.exp(input.zoom * ORBIT.zoomPerNotch), ORBIT.minDistance, ORBIT.maxDistance)
    }
    this.distance = damp(this.distance, this.targetDistance, ORBIT.zoomRate, dt)

    // follow: velocity feed-forward plus eased error (steady at constant speed)
    this.pivotX += this.vx * dt
    this.pivotZ += this.vz * dt
    if (this.grounded) this.pivotY += this.vy * dt
    this.pivotX = damp(this.pivotX, this.x, ORBIT.followRate, dt)
    this.pivotZ = damp(this.pivotZ, this.z, ORBIT.followRate, dt)
    this.pivotY = damp(this.pivotY, this.y + ORBIT.lookHeight, this.grounded ? ORBIT.followRateY : ORBIT.airFollowRateY, dt)
    // never trail far behind (large frame gaps)
    const lag = Math.hypot(this.pivotX - this.x, this.pivotZ - this.z)
    if (lag > 1.2) {
      const k = 1.2 / lag
      this.pivotX = this.x + (this.pivotX - this.x) * k
      this.pivotZ = this.z + (this.pivotZ - this.z) * k
    }
    this.pivotY = clamp(this.pivotY, this.y + ORBIT.lookHeight - 1.0, this.y + ORBIT.lookHeight + 1.0)

    // terrain collision: fast pull-in, slow release
    const limit = this.collisionLimit(height)
    if (limit < this.boom) this.boom = Math.min(this.boom, damp(this.boom, limit, ORBIT.pullInRate, dt))
    else this.boom = damp(this.boom, limit, ORBIT.releaseRate, dt)

    // field of view: a hint wider while sprinting
    const sprint = smoothstep(PLAYER.runSpeed, PLAYER.sprintSpeed, this.speed)
    this.fov = damp(this.fov, verticalFovFor(aspect, ORBIT.baseFov) + ORBIT.sprintFovDelta * sprint, 2.5, dt)
    return this.solvePose(height)
  }

  /** Longest boom (<= distance) whose ray from the look-at point stays above the terrain. */
  collisionLimit(height: HeightFn): number {
    const cp = Math.cos(this.pitch)
    const bx = Math.sin(this.yaw) * cp
    const by = -Math.sin(this.pitch)
    const bz = Math.cos(this.yaw) * cp
    const n = ORBIT.collisionSamples
    const dist = this.distance
    for (let i = 1; i <= n; i++) {
      const d = (dist * i) / n
      if (!this.blocked(height, bx, by, bz, d)) continue
      let lo = (dist * (i - 1)) / n
      let hi = d
      for (let k = 0; k < 5; k++) {
        const m = (lo + hi) * 0.5
        if (this.blocked(height, bx, by, bz, m)) hi = m
        else lo = m
      }
      return Math.max(ORBIT.nearest, lo)
    }
    return dist
  }

  private blocked(height: HeightFn, bx: number, by: number, bz: number, d: number): boolean {
    return this.pivotY + by * d < height(this.pivotX + bx * d, this.pivotZ + bz * d) + ORBIT.clearance
  }

  private solvePose(height: HeightFn): CameraPoseOut {
    const cp = Math.cos(this.pitch)
    const d = Math.max(ORBIT.nearest, this.boom)
    const cx = this.pivotX + Math.sin(this.yaw) * cp * d
    let cy = this.pivotY - Math.sin(this.pitch) * d
    const cz = this.pivotZ + Math.cos(this.yaw) * cp * d
    const floor = height(cx, cz) + ORBIT.clearance * 0.8
    if (cy < floor) cy = floor
    const lx = this.pivotX - cx
    const ly = this.pivotY - cy
    const lz = this.pivotZ - cz
    const horizontal = Math.hypot(lx, lz)
    const p = this.pose
    p.x = cx
    p.y = cy
    p.z = cz
    p.yaw = horizontal > 1e-3 ? yawOf(lx, lz) : this.yaw
    p.pitch = Math.atan2(ly, Math.max(horizontal, 1e-3))
    p.roll = 0
    p.fov = this.fov
    p.focusDistance = Math.hypot(lx, ly, lz)
    p.speed = this.speed
    p.groundHeight = floor - ORBIT.clearance * 0.8
    this.headDistance = Math.hypot(cx - this.x, cy - (this.y + ORBIT.headHeight), cz - this.z)
    return p
  }
}

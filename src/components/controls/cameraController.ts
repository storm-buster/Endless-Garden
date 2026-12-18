import { clamp, damp, smootherstep } from '../../utils/math'
import { angleDelta, dampAngle, lerpAngle, lerpRate, moveToward, wrapAngle, yawOf } from './angles'
import {
  WALK,
  bobOffset,
  createWalkState,
  groundTarget,
  stepBob,
  stepDip,
  stepWalkVertical,
  wishVelocity,
  type BobOffset,
  type HeightFn,
  type WalkState,
} from './walk'
import {
  createDirector,
  createDirectorOutput,
  stepDirector,
  type DirectorContext,
  type DirectorOutput,
  type DirectorState,
} from './director'
import { terrainRayDistance } from './focus'

/**
 * The camera brain (framework-free, unit-tested). One physical state — position,
 * velocity, look — is steered by two drivers:
 *
 *   explore    user input (walk/run/jump, eased mouse or touch look, head bob)
 *   cinematic  the director (endless noise-driven path, framing, focus)
 *
 * A mode switch never moves the camera: the incoming driver starts from the current
 * pose and an eased blend weight hands over velocity, altitude and look targets.
 */
export type ControllerMode = 'explore' | 'cinematic'

export const CONTROLLER = {
  pitchLimit: 1.45,
  /** eased look (1/s): explore mouse smoothing / cinematic camera operator */
  exploreLookRate: 18,
  cinematicLookRate: 0.85,
  cinematicVelocityRate: 0.75,
  blendInSeconds: 3.2,
  blendOutSeconds: 1.8,
  cinematicClearance: 0.55,
  /** user look offsets in cinematic mode relax after this many seconds */
  offsetHold: 1.6,
  baseFov: 60,
  cinematicFovDelta: -6,
  runFovDelta: 3,
  /** minimal horizontal field of view on portrait screens (degrees) */
  portraitMinHorizontalFov: 50,
  maxFov: 80,
} as const

export interface ControllerInput {
  moveX: number
  moveY: number
  run: boolean
  jumpPressed: boolean
  jumpHeld: boolean
  /** look rotation since the last frame (radians) */
  lookYaw: number
  lookPitch: number
}

export interface ControllerSettings {
  headBob: boolean
  aspect: number
}

export interface CameraPoseOut {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
  roll: number
  fov: number
  focusDistance: number
  speed: number
  groundHeight: number
}

export function verticalFovFor(aspect: number, base: number): number {
  const half = (CONTROLLER.portraitMinHorizontalFov * Math.PI) / 360
  const needed = (2 * Math.atan(Math.tan(half) / Math.max(0.2, aspect)) * 180) / Math.PI
  return clamp(Math.max(base, needed), base, CONTROLLER.maxFov)
}

export class CameraController {
  readonly walk: WalkState
  mode: ControllerMode = 'explore'
  /** linear blend progress 0 (explore) .. 1 (cinematic) */
  blend = 0
  /** look state: `yaw`/`pitch` are the eased base; offsets are cinematic glances */
  yaw = 0
  pitch = 0
  targetYaw = 0
  targetPitch = 0
  offsetYaw = 0
  offsetPitch = 0
  offsetYawSmooth = 0
  offsetPitchSmooth = 0
  offsetIdle = 0
  /** extra eye height requested at startup (?cam=…,height); released on first move */
  hover = 0
  private hoverHeld = true
  fov: number = CONTROLLER.baseFov
  focus = 12
  readonly director: DirectorState
  readonly shot: DirectorOutput = createDirectorOutput()
  readonly pose: CameraPoseOut = {
    x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, fov: CONTROLLER.baseFov, focusDistance: 12, speed: 0, groundHeight: 0,
  }
  private readonly bob: BobOffset = { y: 0, side: 0, roll: 0, pitch: 0 }
  private readonly wish: [number, number] = [0, 0]

  constructor(x: number, z: number, yaw: number, pitch: number, eye: number, height: HeightFn, seed = 1) {
    const g = height(x, z)
    this.walk = createWalkState(x, g + eye, z, eye)
    this.walk.ground = g
    this.yaw = this.targetYaw = yaw
    this.pitch = this.targetPitch = clamp(pitch, -CONTROLLER.pitchLimit, CONTROLLER.pitchLimit)
    this.director = createDirector(seed, yaw)
    this.syncPose()
  }

  /** Writes the current state into pose without advancing time. */
  syncPose(): CameraPoseOut {
    const p = this.pose
    p.x = this.walk.x
    p.y = this.walk.y
    p.z = this.walk.z
    p.yaw = this.viewYaw
    p.pitch = clamp(this.viewPitch, -CONTROLLER.pitchLimit, CONTROLLER.pitchLimit)
    p.roll = 0
    p.fov = this.fov
    p.focusDistance = this.focus
    p.speed = Math.hypot(this.walk.vx, this.walk.vz)
    p.groundHeight = this.walk.ground
    return p
  }

  /** Current look direction including cinematic glances. */
  get viewYaw(): number {
    return this.yaw + this.offsetYawSmooth * this.weight
  }

  get viewPitch(): number {
    return this.pitch + this.offsetPitchSmooth * this.weight
  }

  /** Eased cinematic weight 0..1. */
  get weight(): number {
    return smootherstep(0, 1, this.blend)
  }

  setMode(mode: ControllerMode): void {
    if (mode === this.mode) return
    const w = this.walk
    if (mode === 'cinematic') {
      const moving = Math.hypot(w.vx, w.vz) > 0.3
      this.director.heading = moving ? yawOf(w.vx, w.vz) : this.viewYaw
      this.offsetYaw = this.offsetPitch = this.offsetYawSmooth = this.offsetPitchSmooth = 0
      w.airborne = false
      w.vy = 0
    } else {
      // fold the glance into the base look and hand it to the user
      const yaw = this.viewYaw
      const pitch = clamp(this.viewPitch, -CONTROLLER.pitchLimit, CONTROLLER.pitchLimit)
      this.yaw = this.targetYaw = yaw
      this.pitch = this.targetPitch = pitch
      this.offsetYaw = this.offsetPitch = this.offsetYawSmooth = this.offsetPitchSmooth = 0
    }
    this.mode = mode
  }

  /** Instantly places the camera (no smoothing, no blend), e.g. QA teleports. */
  teleport(x: number, z: number, height: HeightFn, yaw?: number, pitch?: number): void {
    const w = this.walk
    w.x = x
    w.z = z
    w.ground = height(x, z)
    w.y = w.ground + w.eye
    w.vx = w.vz = w.vy = 0
    w.airborne = false
    w.dip = w.dipVel = 0
    w.bobAmount = 0
    if (yaw !== undefined) this.yaw = this.targetYaw = yaw
    else this.yaw = this.targetYaw = this.viewYaw
    if (pitch !== undefined) this.pitch = this.targetPitch = clamp(pitch, -CONTROLLER.pitchLimit, CONTROLLER.pitchLimit)
    else this.pitch = this.targetPitch = clamp(this.viewPitch, -CONTROLLER.pitchLimit, CONTROLLER.pitchLimit)
    this.offsetYaw = this.offsetPitch = this.offsetYawSmooth = this.offsetPitchSmooth = 0
    this.blend = this.mode === 'cinematic' ? 1 : 0
    this.director.heading = this.yaw
    this.focus = 12
    this.hover = 0
  }

  update(dt: number, input: ControllerInput, env: DirectorContext, settings: ControllerSettings, height: HeightFn): CameraPoseOut {
    const w = this.walk
    const cine = this.mode === 'cinematic'
    this.blend = moveToward(this.blend, cine ? 1 : 0, dt / (cine ? CONTROLLER.blendInSeconds : CONTROLLER.blendOutSeconds))
    const k = this.weight

    // --- look input --------------------------------------------------------------
    if (cine) {
      this.offsetYaw = clamp(this.offsetYaw + input.lookYaw, -1.2, 1.2)
      this.offsetPitch = clamp(this.offsetPitch + input.lookPitch, -0.6, 0.6)
      const looking = input.lookYaw !== 0 || input.lookPitch !== 0
      this.offsetIdle = looking ? 0 : this.offsetIdle + dt
      if (this.offsetIdle > CONTROLLER.offsetHold) {
        this.offsetYaw = damp(this.offsetYaw, 0, 0.45, dt)
        this.offsetPitch = damp(this.offsetPitch, 0, 0.45, dt)
      }
    } else {
      this.targetYaw += input.lookYaw
      this.targetPitch = clamp(this.targetPitch + input.lookPitch, -CONTROLLER.pitchLimit, CONTROLLER.pitchLimit)
    }
    this.offsetYawSmooth = damp(this.offsetYawSmooth, this.offsetYaw, 10, dt)
    this.offsetPitchSmooth = damp(this.offsetPitchSmooth, this.offsetPitch, 10, dt)

    // --- director -------------------------------------------------------------------
    if (cine || k > 0) stepDirector(this.director, dt, env, this.shot)
    const shot = this.shot

    // --- horizontal motion --------------------------------------------------------
    const moving = input.moveX !== 0 || input.moveY !== 0
    if (moving || input.jumpPressed || cine) this.hoverHeld = false
    if (!this.hoverHeld) this.hover = Math.abs(this.hover) > 0.01 ? damp(this.hover, 0, 1.1, dt) : 0
    wishVelocity(cine ? 0 : input.moveX, cine ? 0 : input.moveY, input.run, this.yaw, this.wish)
    let wishX = this.wish[0]
    let wishZ = this.wish[1]
    if (k > 0) {
      const cx = -Math.sin(shot.heading) * shot.speed
      const cz = -Math.cos(shot.heading) * shot.speed
      wishX += (cx - wishX) * k
      wishZ += (cz - wishZ) * k
    }
    const cur = Math.hypot(w.vx, w.vz)
    const want = Math.hypot(wishX, wishZ)
    const exploreRate = want > cur + 1e-3 ? WALK.accel : WALK.decel
    const rate = lerpRate(exploreRate, CONTROLLER.cinematicVelocityRate, k)
    w.vx = damp(w.vx, wishX, rate, dt)
    w.vz = damp(w.vz, wishZ, rate, dt)
    if (want === 0 && Math.hypot(w.vx, w.vz) < 0.004) w.vx = w.vz = 0
    w.x += w.vx * dt
    w.z += w.vz * dt

    // --- vertical -----------------------------------------------------------------
    const eyeBase = w.eye
    w.eye = eyeBase + this.hover
    if (k <= 0) {
      stepWalkVertical(w, input.jumpPressed && !cine, input.jumpHeld, dt, height)
    } else {
      w.airborne = false
      w.vy = 0
      w.ground = height(w.x, w.z)
      const sp = Math.hypot(w.vx, w.vz)
      const fx = sp > 0.05 ? w.vx / sp : -Math.sin(shot.heading)
      const fz = sp > 0.05 ? w.vz / sp : -Math.cos(shot.heading)
      const ahead = Math.max(
        w.ground,
        height(w.x + fx * 4, w.z + fz * 4),
        height(w.x + fx * 9, w.z + fz * 9) - 0.25,
      )
      const cineY = ahead + shot.altitude
      const exploreY = groundTarget(height, w.x, w.z, w.vx, w.vz) + w.eye
      const targetY = exploreY + (cineY - exploreY) * k
      w.y = damp(w.y, targetY, lerpRate(WALK.groundFollow, 1.5, k), dt)
      w.y = Math.max(w.y, w.ground + WALK.minClearance + (CONTROLLER.cinematicClearance - WALK.minClearance) * k)
    }
    w.eye = eyeBase
    stepDip(w, dt)
    stepBob(w, dt, settings.headBob ? 1 - k : 0)

    // --- look ---------------------------------------------------------------------
    const lookTargetYaw = k > 0 ? lerpAngle(this.targetYaw, shot.lookYaw, k) : this.targetYaw
    const lookTargetPitch = this.targetPitch + (shot.lookPitch - this.targetPitch) * k
    const lookRate = lerpRate(CONTROLLER.exploreLookRate, CONTROLLER.cinematicLookRate, k)
    this.yaw = dampAngle(this.yaw, lookTargetYaw, lookRate, dt)
    this.pitch = damp(this.pitch, lookTargetPitch, lookRate, dt)
    if (Math.abs(this.yaw) > 64) {
      // keep numbers small without a visible jump
      const wrapped = wrapAngle(this.yaw)
      this.targetYaw += wrapped - this.yaw
      this.yaw = wrapped
    }

    // --- output pose --------------------------------------------------------------
    const bob = bobOffset(w, this.bob)
    const viewYaw = this.viewYaw
    const viewPitch = clamp(this.viewPitch, -CONTROLLER.pitchLimit, CONTROLLER.pitchLimit)
    const rx = Math.cos(viewYaw)
    const rz = -Math.sin(viewYaw)
    const p = this.pose
    p.x = w.x + rx * bob.side
    p.z = w.z + rz * bob.side
    p.y = w.y + w.dip + bob.y
    p.yaw = viewYaw
    p.pitch = viewPitch + bob.pitch
    p.roll = bob.roll
    p.speed = Math.hypot(w.vx, w.vz)
    p.groundHeight = w.ground

    // field of view: wider on portrait screens, a hint wider when running, tighter in cinematic
    const base = verticalFovFor(settings.aspect, CONTROLLER.baseFov)
    const runKick = CONTROLLER.runFovDelta * clamp((p.speed - WALK.walkSpeed) / (WALK.runSpeed - WALK.walkSpeed), 0, 1) * (1 - k)
    const fovTarget = base + runKick + CONTROLLER.cinematicFovDelta * k
    this.fov = damp(this.fov, fovTarget, 2.5, dt)
    p.fov = this.fov

    // focus distance: what the lens looks at (terrain hit), or flowers near the lens
    const cp = Math.cos(viewPitch)
    const hit = terrainRayDistance(height, p.x, p.y, p.z, -Math.sin(viewYaw) * cp, Math.sin(viewPitch), -Math.cos(viewYaw) * cp)
    const exploreFocus = clamp(hit, 1.5, 120)
    let cineFocus = clamp(hit, 2, 40)
    cineFocus += (shot.nearDistance - cineFocus) * shot.nearFocus
    const focusTarget = exploreFocus + (cineFocus - exploreFocus) * k
    this.focus = Math.exp(damp(Math.log(Math.max(0.5, this.focus)), Math.log(focusTarget), 2.2, dt))
    p.focusDistance = this.focus
    return p
  }

  /** Signed yaw error between the look and the director's wish (for tests). */
  lookError(): number {
    return angleDelta(this.viewYaw, this.shot.lookYaw)
  }
}

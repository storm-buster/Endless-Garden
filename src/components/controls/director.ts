import { noise2 } from '../../systems/terrain/noise'
import { clamp, saturate, smoothstep } from '../../utils/math'
import { angleDelta, yawOf } from './angles'

/**
 * Cinematic "director" (pure, deterministic): decides where the camera travels and
 * what it frames. Everything is driven by slow gradient noise of a private clock, so
 * the path never repeats and never ends:
 *
 *  - travel heading meanders, and is gently pulled toward the sun around golden hour
 *    and sunset (dawn too) and toward the moon at night;
 *  - altitude alternates between gliding low among the flowers (0.7–1.2 m) and
 *    rising for vistas (4–8 m), lower at night so the fireflies stay close;
 *  - speed breathes, with occasional slow, contemplative drifts;
 *  - the look wanders around the heading but is attracted to the sun/moon, slightly
 *    off-centre for nicer compositions;
 *  - a focus intent: near flowers while gliding low, the framed distance for vistas.
 */
export interface DirectorState {
  /** private clock (s) */
  t: number
  /** travel yaw (radians) */
  heading: number
  /** per-session noise offset */
  seed: number
  /** framed look (continuous, never wrapped) and its pan/tilt velocities */
  lookYaw: number
  lookPitch: number
  panVel: number
  tiltVel: number
}

export interface DirectorContext {
  sunDirection: { x: number; y: number; z: number }
  moonDirection: { x: number; y: number; z: number }
  phases: { dawn: number; golden: number; sunset: number; twilight: number; night: number }
}

export interface DirectorOutput {
  heading: number
  /** m/s */
  speed: number
  /** metres above the terrain */
  altitude: number
  lookYaw: number
  lookPitch: number
  /** 0..1: how much the shot is about the flowers right in front of the lens */
  nearFocus: number
  /** distance (m) of those near flowers */
  nearDistance: number
  /** 0..1 high-altitude (vista) factor */
  vista: number
}

export function createDirector(seed: number, heading: number): DirectorState {
  return { t: 0, heading, seed: (seed % 997) * 13.37, lookYaw: heading, lookPitch: 0, panVel: 0, tiltVel: 0 }
}

export function createDirectorOutput(): DirectorOutput {
  return { heading: 0, speed: 0, altitude: 1, lookYaw: 0, lookPitch: 0, nearFocus: 0, nearDistance: 4, vista: 0 }
}

export const DIRECTOR_LIMITS = {
  lowMin: 0.7,
  lowMax: 1.2,
  highMin: 4,
  highMax: 8,
  pitchMin: -0.3,
  pitchMax: 0.34,
  /** fluid-head limits (rad/s) */
  maxPan: 0.32,
  maxTilt: 0.12,
} as const

/** Ease toward a target with a bounded, smoothed angular velocity (a fluid tripod head). */
function fluidHead(value: number, vel: number, error: number, maxRate: number, dt: number): [number, number] {
  const wanted = clamp(error * 0.55, -maxRate, maxRate)
  const v = vel + (wanted - vel) * (1 - Math.exp(-1.6 * dt))
  return [value + v * dt, v]
}

/** 1D slice of the shared gradient noise, roughly in [-1, 1]. */
function n1(s: DirectorState, freq: number, lane: number): number {
  return noise2(s.t * freq + s.seed, lane * 17.13 + 3.7)
}

/** How strongly the sun / moon attract the camera at this time of day. */
export function celestialWeights(ctx: DirectorContext): { sun: number; moon: number } {
  const p = ctx.phases
  const sunLow = smoothstep(-0.16, -0.02, ctx.sunDirection.y) * (1 - smoothstep(0.35, 0.6, ctx.sunDirection.y))
  const sun = saturate(p.dawn * 0.9 + p.golden * 0.9 + p.sunset + p.twilight * 0.6) * sunLow
  const moonUp = smoothstep(0.02, 0.2, ctx.moonDirection.y)
  const moon = saturate(p.night * 0.65 + p.twilight * 0.15) * moonUp * (1 - sun)
  return { sun, moon }
}

/** Advances the director by dt (s) and writes its wishes into `out`. */
export function stepDirector(s: DirectorState, dt: number, ctx: DirectorContext, out: DirectorOutput): DirectorOutput {
  s.t += dt
  const { sun, moon } = celestialWeights(ctx)
  const sunYaw = yawOf(ctx.sunDirection.x, ctx.sunDirection.z)
  const moonYaw = yawOf(ctx.moonDirection.x, ctx.moonDirection.z)
  const night = ctx.phases.night

  // --- heading: meander + gentle pull toward the light ---------------------------
  const wander = 0.085 * n1(s, 0.019, 1) + 0.04 * n1(s, 0.057, 2)
  const approach = 0.95 * n1(s, 0.0075, 3) // approach the light diagonally, not always head-on
  let pull = 0
  if (sun > 0) pull += 0.04 * sun * angleDelta(s.heading, sunYaw + approach)
  if (moon > 0) pull += 0.03 * moon * angleDelta(s.heading, moonYaw + approach * 1.4)
  s.heading += (wander + pull) * dt
  if (Math.abs(s.heading) > 64) s.heading = Math.atan2(Math.sin(s.heading), Math.cos(s.heading))

  // --- altitude: low glides with occasional vistas --------------------------------
  const vistaNoise = n1(s, 0.0105, 4) + 0.12 * ctx.phases.golden - 0.3 * night
  const vista = smoothstep(0.16, 0.5, vistaNoise)
  const low = clamp(0.95 + 0.28 * n1(s, 0.031, 5), DIRECTOR_LIMITS.lowMin, DIRECTOR_LIMITS.lowMax)
  const high = clamp(6 + 2.4 * n1(s, 0.017, 6), DIRECTOR_LIMITS.highMin, DIRECTOR_LIMITS.highMax)
  out.altitude = low + (high - low) * vista
  out.vista = vista

  // --- speed: slow glides, faster over vistas, sometimes an almost still drift -----
  const calm = smoothstep(-0.55, -0.08, n1(s, 0.014, 7))
  const base = 1.0 + (2.5 - 1.0) * vista
  out.speed = base * (0.32 + 0.68 * calm) * (1 + 0.12 * n1(s, 0.07, 8))
  out.heading = s.heading

  // --- look: wander around the heading, attracted to the sun / moon ---------------
  // Directions are blended as vectors (continuous except in degenerate cases) and the
  // framed look follows through a rate-limited fluid head, so pans stay slow and eased.
  const wanderYaw = s.heading + 0.42 * n1(s, 0.027, 9) + 0.12 * n1(s, 0.081, 10)
  const composition = 0.2 * n1(s, 0.02, 11) // keep the light slightly off-centre
  const ws = 0.85 * sun
  const wm = 0.6 * moon
  const wb = Math.max(0, 1 - ws - wm)
  const vx = wb * -Math.sin(wanderYaw) + ws * -Math.sin(sunYaw + composition) + wm * -Math.sin(moonYaw + composition * 1.6)
  const vz = wb * -Math.cos(wanderYaw) + ws * -Math.cos(sunYaw + composition) + wm * -Math.cos(moonYaw + composition * 1.6)
  const targetYaw = vx * vx + vz * vz > 1e-6 ? yawOf(vx, vz) : wanderYaw
  ;[s.lookYaw, s.panVel] = fluidHead(s.lookYaw, s.panVel, angleDelta(s.lookYaw, targetYaw), DIRECTOR_LIMITS.maxPan, dt)
  out.lookYaw = s.lookYaw

  let pitch = -0.02 - 0.15 * vista + 0.045 * n1(s, 0.023, 12)
  pitch += 0.03 * sun * (1 - vista)
  const moonElevation = Math.asin(clamp(ctx.moonDirection.y, -1, 1))
  pitch += moon * Math.min(0.3, Math.max(0, moonElevation * 0.42))
  const targetPitch = clamp(pitch, DIRECTOR_LIMITS.pitchMin, DIRECTOR_LIMITS.pitchMax)
  ;[s.lookPitch, s.tiltVel] = fluidHead(s.lookPitch, s.tiltVel, targetPitch - s.lookPitch, DIRECTOR_LIMITS.maxTilt, dt)
  out.lookPitch = clamp(s.lookPitch, DIRECTOR_LIMITS.pitchMin - 0.6, DIRECTOR_LIMITS.pitchMax + 0.6)

  // --- focus: sometimes on the flowers right in front of the lens ------------------
  out.nearFocus = smoothstep(-0.1, 0.35, n1(s, 0.016, 13)) * (1 - vista)
  out.nearDistance = 2.6 + 2.2 * (0.5 + 0.5 * n1(s, 0.04, 14))
  return out
}

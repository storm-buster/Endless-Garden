import { smoothstep } from '../../../utils/math'
import type { EventContext, V4 } from './types'

/**
 * Small helpers shared by the events. Azimuth convention (same as the audio cues):
 * 0 = north (-Z), +π/2 = east (+X); a direction of azimuth a is (sin a, -cos a) in xz.
 * Camera yaw convention: 0 looks toward -Z, positive turns toward -X (west), so the
 * view azimuth is -yaw.
 */
export const DEG = Math.PI / 180
const TAU = Math.PI * 2

/** wraps an angle into [-π, π) */
export function wrapAngle(a: number): number {
  return a - TAU * Math.floor((a + Math.PI) / TAU)
}

/** absolute angular difference in [0, π] */
export function angleDiff(a: number, b: number): number {
  return Math.abs(wrapAngle(a - b))
}

/** azimuth of the xz direction (dx, dz) */
export function azimuthOf(dx: number, dz: number): number {
  return Math.atan2(dx, -dz)
}

/** azimuth the camera looks toward */
export function viewAzimuth(yaw: number): number {
  return wrapAngle(-yaw)
}

/** azimuth of the blood moon */
export function moonAzimuth(ctx: EventContext): number {
  return azimuthOf(ctx.moonX, ctx.moonZ)
}

/** half-angle (rad) of the "is it on screen" test: wider than the real view (≈ 46° × 30°) */
export const VIEW_HALF_ANGLE = 70 * DEG
const VIEW_COS = Math.cos(VIEW_HALF_ANGLE)

/** true while the blood moon is inside the camera's (generous) view cone */
export function moonInView(ctx: EventContext): boolean {
  const cp = Math.cos(ctx.pitch)
  const fx = -Math.sin(ctx.yaw) * cp
  const fy = Math.sin(ctx.pitch)
  const fz = -Math.cos(ctx.yaw) * cp
  return fx * ctx.moonX + fy * ctx.moonY + fz * ctx.moonZ > VIEW_COS
}

/** attack → hold → release (smoothstep edges), continuous everywhere, 0 outside */
export function ahr(t: number, attack: number, hold: number, release: number): number {
  if (t <= 0) return 0
  if (t < attack) return smoothstep(0, attack, t)
  const r0 = attack + hold
  if (t <= r0) return 1
  return 1 - smoothstep(r0, r0 + release, t)
}

export function setV4(c: V4, x: number, y: number, z: number, w: number): void {
  c.x = x
  c.y = y
  c.z = z
  c.w = w
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

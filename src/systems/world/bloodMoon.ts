import { Color, Vector3 } from 'three'
import { MonotoneTrack } from '../../utils/monotoneSpline'
import { DEG2RAD, saturate, smoothstep } from '../../utils/math'
import { worldUniforms } from './worldUniforms'
import type { EnvironmentState } from '../lighting/environment'

/**
 * The crimson blood moon of the Inverted World: its path through the 24 h cycle, its
 * transition choreography and the uniforms the sky, the lighting and the materials read.
 * The values are computed by computeEnvironment (environment.ts, pure) and copied to the
 * uniforms by updateBloodMoon (EnvironmentController, every frame).
 *
 * PATH. It never sets. It hangs low over the west-north-west horizon (in front of the
 * opening view, yaw 70°) at sunset (≈3.5° high, its huge disc emerging from the burning
 * horizon), climbs to ≈17° at midnight (still in front of the spawn view) and sinks back
 * behind the storm clouds through the day, drifting a little against the sun's direction.
 *
 * UNIFORMS (GLSL: src/shaders/common/world.glsl)
 *
 *  uBloodMoonDir    unit vector toward the moon (always ≥ 3° above the horizon).
 *
 *  uBloodMoon.x     VISIBILITY 0..1 — how much of the disc the sky shows:
 *                   transition visibility × period visibility.
 *                   - transition: the garden sun and moon darken first (their light is gone
 *                     by blend ≈ 0.45); the disc fades in as a DARK eclipsed disc between
 *                     blend 0.04 and 0.32 (visibility rises before the reveal starts).
 *                   - period (settled Inverted World): morning ≈ 0.3 (faint behind thick grey
 *                     cloud), afternoon ≈ 0.5 (partially obscured), sunset ≈ 0.9 (massive,
 *                     emerging through the burning horizon), midnight 1 (most magnificent).
 *  uBloodMoon.y     angular radius (rad): ≈ 0.075, up to 14 % larger near the horizon.
 *  uBloodMoon.z     REVEAL 0..1 (transition only; 1 whenever the Inverted World is settled):
 *                     0          dark eclipsed disc, no ring
 *                     0.15–0.35  a thin crimson ring around the dark disc (corona-like)
 *                     → 1        crimson spreading across the lit surface
 *                   reveal(blend) = 0.35·smoothstep(0.26, 0.66, b) + 0.65·smoothstep(0.6, 1, b)
 *                   (ring stage ≈ blend 0.44–0.65). Leaving the world plays it backwards.
 *  uBloodMoon.w     PULSE 0..1 = (0.2 × slow breathing (≈ 9.7 s / 31 s) + 0.8 × the
 *                   crimson-pulse surge uInvGaze.w) × visibility. Brighten disc + halo with it.
 *  uBloodMoonLight  crimson light colour × intensity (linear radiance). Exactly the blood
 *                   moon's share of the key light (uKeyLightColor), incl. reveal, period and
 *                   pulse: ≈ (0.8, 0.05, 0.03) at midnight, ≈ 0.2 red in the morning, 0 in the
 *                   garden. Use for the halo, fog in-scatter and rim light.
 */
export const BLOOD_MOON_RADIUS = 0.075 // rad: ≈ 5.2 × the garden moon (0.0145)

/** Crimson moonlight (linear) and its key-light intensity at full reveal, moonI = 1. */
export const BLOOD_MOON_LIGHT_COLOR = new Color().setStyle('#ff4a3a')
export const BLOOD_MOON_LIGHT_INTENSITY = 0.8

/** (hour, elevation in degrees) — the arc of the blood moon. */
const ELEVATION_KEYS: readonly [number, number][] = [
  [0.0, 17],
  [3.0, 16],
  [6.0, 12],
  [9.0, 9],
  [12.0, 7],
  [15.5, 5],
  [18.9, 3.5],
  [21.0, 9],
]

/** (hour, visibility 0..1) — how much of the moon the sky lets through in each period. */
const VISIBILITY_KEYS: readonly [number, number][] = [
  [0.0, 1],
  [3.6, 0.95],
  [5.4, 0.7],
  [7.2, 0.34],
  [10.0, 0.3],
  [12.6, 0.42],
  [15.2, 0.52],
  [17.4, 0.72],
  [18.7, 0.9],
  [20.4, 0.96],
  [22.8, 1],
]

function buildTrack(keysIn: readonly [number, number][]): MonotoneTrack {
  const keys = [...keysIn].sort((a, b) => a[0] - b[0])
  const first = keys[0]
  const last = keys[keys.length - 1]
  const knots = [last[0] - 24, ...keys.map((k) => k[0]), first[0] + 24]
  const rows = [[last[1]], ...keys.map((k) => [k[1]]), [first[1]]]
  return new MonotoneTrack(knots, rows)
}

const elevationTrack = buildTrack(ELEVATION_KEYS)
const visibilityTrack = buildTrack(VISIBILITY_KEYS)
const _sample = new Float64Array(1)

/** Camera-yaw convention (0 = north / -Z, +90° = west / -X): the opening view looks along 70°. */
const BASE_YAW = 70 * DEG2RAD
const YAW_SWING = 16 * DEG2RAD

function wrap24(hour: number): number {
  return ((hour % 24) + 24) % 24
}

/** Unit vector toward the blood moon at `hour`. */
export function bloodMoonDirection(hour: number, out: Vector3 = new Vector3()): Vector3 {
  const h = wrap24(hour)
  elevationTrack.evaluate(h, _sample)
  const elev = _sample[0] * DEG2RAD
  const yaw = BASE_YAW + YAW_SWING * Math.sin(((h - 21) / 24) * Math.PI * 2)
  const c = Math.cos(elev)
  return out.set(-Math.sin(yaw) * c, Math.sin(elev), -Math.cos(yaw) * c).normalize()
}

/** Period visibility 0..1 of the settled blood moon at `hour` (clouds, haze, horizon). */
export function bloodMoonPeriodVisibility(hour: number): number {
  visibilityTrack.evaluate(wrap24(hour), _sample)
  return saturate(_sample[0])
}

/** Transition visibility for a world blend (the dark disc appears before the reveal). */
export function bloodMoonVisibility(blend: number): number {
  return smoothstep(0.04, 0.32, blend)
}

/** Transition reveal for a world blend: 0 eclipsed, 0.15–0.35 ring, 1 crimson. */
export function bloodMoonReveal(blend: number): number {
  return 0.35 * smoothstep(0.26, 0.66, blend) + 0.65 * smoothstep(0.6, 1.0, blend)
}

/** Fraction of the moon's light that reaches the land for a reveal (the ring gives little). */
export function bloodMoonRevealLight(reveal: number): number {
  const r = saturate(reveal)
  return r * Math.sqrt(r) // r^1.5
}

/** Slow breathing 0..1 of the blood moon (two incommensurate waves, no visible period). */
export function bloodMoonBreath(seconds: number): number {
  const a = 0.5 - 0.5 * Math.cos((seconds / 9.7) * Math.PI * 2)
  const b = 0.5 - 0.5 * Math.cos((seconds / 31.3) * Math.PI * 2)
  return 0.65 * a + 0.35 * b
}

/** Copies the blood-moon part of the environment into the uniforms (every frame). */
export function updateBloodMoon(env: EnvironmentState): void {
  const u = worldUniforms
  const dir = u.uBloodMoonDir.value.copy(env.bloodMoonDirection)
  // a touch larger near the horizon (the moon illusion, exaggerated)
  const low = 1 - smoothstep(0.02, 0.3, dir.y)
  u.uBloodMoon.value.set(
    env.bloodMoonVisibility,
    BLOOD_MOON_RADIUS * (1 + 0.14 * low),
    env.bloodMoonReveal,
    env.bloodMoonPulse,
  )
  u.uBloodMoonLight.value.copy(env.bloodMoonLight)
}

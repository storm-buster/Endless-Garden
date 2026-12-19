import { Color, Vector3 } from 'three'
import { MonotoneTrack } from '../../utils/monotoneSpline'
import { DEG2RAD, smoothstep } from '../../utils/math'
import { worldUniforms } from './worldUniforms'
import type { WorldState } from './worldState'

/**
 * The crimson blood moon of the Inverted World: its path through the 24 h cycle and the
 * uniforms the sky, the lighting and the materials read (uBloodMoon*).
 *
 * It never sets. It hangs low over the west-north-west horizon (the opening view) at
 * sunset, climbs to dominate the night sky at midnight and sinks back behind the storm
 * clouds through the day, drifting a little against the sun's direction.
 */
export const BLOOD_MOON_RADIUS = 0.075 // rad: ≈ 5.2 × the garden moon (0.0145)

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

function buildElevationTrack(): MonotoneTrack {
  const keys = [...ELEVATION_KEYS].sort((a, b) => a[0] - b[0])
  const first = keys[0]
  const last = keys[keys.length - 1]
  const knots = [last[0] - 24, ...keys.map((k) => k[0]), first[0] + 24]
  const rows = [[last[1]], ...keys.map((k) => [k[1]]), [first[1]]]
  return new MonotoneTrack(knots, rows)
}

const elevationTrack = buildElevationTrack()
const _sample = new Float64Array(1)

/** Camera-yaw convention (0 = north / -Z, +90° = west / -X): the opening view looks along 70°. */
const BASE_YAW = 70 * DEG2RAD
const YAW_SWING = 16 * DEG2RAD

/** Unit vector toward the blood moon at `hour`. */
export function bloodMoonDirection(hour: number, out: Vector3 = new Vector3()): Vector3 {
  const h = ((hour % 24) + 24) % 24
  elevationTrack.evaluate(h, _sample)
  const elev = _sample[0] * DEG2RAD
  const yaw = BASE_YAW + YAW_SWING * Math.sin(((h - 21) / 24) * Math.PI * 2)
  const c = Math.cos(elev)
  return out.set(-Math.sin(yaw) * c, Math.sin(elev), -Math.cos(yaw) * c).normalize()
}

const MOON_CRIMSON = new Color(0.62, 0.06, 0.035)

/**
 * Placeholder lighting hook: writes the blood-moon uniforms from the hour and the world
 * blend. (The Inverted Environment workstream refines visibility / reveal / light.)
 */
export function updateBloodMoon(hour: number, world: WorldState): void {
  const u = worldUniforms
  bloodMoonDirection(hour, u.uBloodMoonDir.value)
  const b = world.blend
  const visibility = smoothstep(0.12, 0.5, b)
  const reveal = smoothstep(0.35, 0.95, b)
  // a touch larger near the horizon (the moon illusion, exaggerated)
  const low = 1 - smoothstep(0.02, 0.3, u.uBloodMoonDir.value.y)
  u.uBloodMoon.value.set(visibility, BLOOD_MOON_RADIUS * (1 + 0.14 * low), reveal, 0)
  u.uBloodMoonLight.value.copy(MOON_CRIMSON).multiplyScalar(visibility * reveal)
}

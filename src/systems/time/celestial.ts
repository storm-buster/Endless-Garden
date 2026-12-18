import { Vector3 } from 'three'
import { DEG2RAD } from '../../utils/math'

/**
 * Simple, physically-shaped model of the sun and moon paths for a meadow at 45°N in
 * late spring. Directions are world-space unit vectors pointing *toward* the body
 * (+X east, +Y up, -Z north).
 *
 * Sun:  rises ≈ 05:52 slightly north of east, culminates ≈ 53° at 12:24 in the south,
 *       sets ≈ 18:56 slightly north of west.
 * Moon: a waxing-gibbous moon that rises in the east during the golden hour, rides
 *       high through the night and sets in the west after sunrise.
 */
const LATITUDE = 45 * DEG2RAD
const SUN_DECLINATION = 8 * DEG2RAD
export const SOLAR_NOON = 12.4
const MOON_DECLINATION = 12 * DEG2RAD
const MOON_TRANSIT = 0.6 // hours (≈ 12 h after solar noon, slightly later)
const MOON_RATE = 14.5 // degrees of hour angle per hour (the moon lags the sun)

function equatorialToWorld(hourAngle: number, declination: number, out: Vector3): Vector3 {
  const sinLat = Math.sin(LATITUDE)
  const cosLat = Math.cos(LATITUDE)
  const east = -Math.cos(declination) * Math.sin(hourAngle)
  const north = Math.sin(declination) * cosLat - Math.cos(declination) * sinLat * Math.cos(hourAngle)
  const up = Math.sin(declination) * sinLat + Math.cos(declination) * cosLat * Math.cos(hourAngle)
  return out.set(east, up, -north).normalize()
}

export function sunDirection(hour: number, out: Vector3 = new Vector3()): Vector3 {
  const hourAngle = (hour - SOLAR_NOON) * 15 * DEG2RAD
  return equatorialToWorld(hourAngle, SUN_DECLINATION, out)
}

export function moonDirection(hour: number, out: Vector3 = new Vector3()): Vector3 {
  let dh = hour - MOON_TRANSIT
  if (dh > 12) dh -= 24
  if (dh < -12) dh += 24
  const hourAngle = dh * MOON_RATE * DEG2RAD
  return equatorialToWorld(hourAngle, MOON_DECLINATION, out)
}

/** Elevation angle (radians) of a direction vector. */
export function elevationOf(dir: Vector3): number {
  return Math.asin(Math.max(-1, Math.min(1, dir.y)))
}

const _tmp = new Vector3()

/** Finds the hour (by bisection) at which the sun crosses the horizon. */
function findCrossing(lo: number, hi: number, rising: boolean): number {
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    const up = sunDirection(mid, _tmp).y > 0
    if (up === rising) hi = mid
    else lo = mid
  }
  return (lo + hi) / 2
}

/** Sunrise / sunset hours of the model (used for UI markers). */
export const SUNRISE_HOUR = findCrossing(SOLAR_NOON - 12, SOLAR_NOON, true)
export const SUNSET_HOUR = findCrossing(SOLAR_NOON, SOLAR_NOON + 12, false)

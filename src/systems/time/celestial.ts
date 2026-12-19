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

/** World azimuth of a direction (radians, atan2(x, -z): 0 = north/-Z, +π/2 = east/+X). */
export function azimuthOf(dir: Vector3): number {
  return Math.atan2(dir.x, -dir.z)
}

/**
 * Spherical interpolation between two unit directions (t = 0 → a, 1 → b), written into
 * `out` (may alias a or b). For two directions above the horizon the arc stays above it.
 */
export function slerpDirection(a: Vector3, b: Vector3, t: number, out: Vector3): Vector3 {
  if (t <= 0) return out.copy(a)
  if (t >= 1) return out.copy(b)
  const ax = a.x
  const ay = a.y
  const az = a.z
  const bx = b.x
  const by = b.y
  const bz = b.z
  const d = Math.max(-1, Math.min(1, ax * bx + ay * by + az * bz))
  let wa: number
  let wb: number
  if (d > 0.9995 || d < -0.9995) {
    // (nearly) parallel: linear; (nearly) opposite cannot happen above the horizon
    wa = 1 - t
    wb = t
  } else {
    const th = Math.acos(d)
    const s = Math.sin(th)
    wa = Math.sin((1 - t) * th) / s
    wb = Math.sin(t * th) / s
  }
  out.set(ax * wa + bx * wb, ay * wa + by * wb, az * wa + bz * wb)
  const len = out.length()
  return len > 1e-6 ? out.multiplyScalar(1 / len) : out.copy(t < 0.5 ? a : b)
}

/**
 * Lowers a direction toward the horizon, keeping its azimuth: the elevation moves by
 * `amount` (0..1) of the way toward `minElevation` (radians); directions already lower
 * than that are left alone. Writes into `dir`.
 */
export function lowerTowardHorizon(dir: Vector3, amount: number, minElevation: number): Vector3 {
  if (amount <= 0) return dir
  const h = Math.hypot(dir.x, dir.z)
  if (h < 1e-6) return dir
  const el = Math.atan2(dir.y, h)
  const target = Math.min(el, minElevation)
  const e = el + (target - el) * Math.min(1, amount)
  const c = Math.cos(e) / h
  return dir.set(dir.x * c, Math.sin(e), dir.z * c)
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

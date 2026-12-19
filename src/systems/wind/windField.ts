import { fastNoise2 as noise2 } from '../effects/fastNoise'
import { worldUniforms } from '../world/worldUniforms'
import { windState } from './windState'

/**
 * CPU twin of src/shaders/common/wind.glsl (egWindWave / egWindGustAt / egWindFrontAt /
 * egWindStillAt / egWindVector), for particles simulated on the CPU, audio intensity,
 * camera sway, tests…
 * Every constant and operation mirrors the GLSL; change both together. The Inverted World
 * terms read the same uniform values the GPU sees (worldUniforms).
 */

/** Fixed frame of the anisotropic wind patterns (EG_WIND_AXIS in wind.glsl). */
export const WIND_AXIS_X = 0.940376
export const WIND_AXIS_Z = 0.340136

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Along-wind coordinate of a world-space vector in the fixed wind frame. */
export function windAlong(px: number, pz: number): number {
  return px * WIND_AXIS_X + pz * WIND_AXIS_Z
}

/** Across-wind coordinate of a world-space vector in the fixed wind frame. */
export function windAcross(px: number, pz: number): number {
  return WIND_AXIS_X * pz - WIND_AXIS_Z * px
}

/** Rolling breeze waves in [0, 1] at a world position (twin of egWindWave). */
export function windWave(x: number, z: number): number {
  const ox = windState.offset.x
  const oz = windState.offset.y
  const p1x = x - ox
  const p1z = z - oz
  const p2x = x - ox * 1.3
  const p2z = z - oz * 1.3
  const n =
    noise2(windAlong(p1x, p1z) * 0.055, windAcross(p1x, p1z) * 0.022) * 0.65 +
    noise2(windAlong(p2x, p2z) * 0.13 + 3.1, windAcross(p2x, p2z) * 0.07 + 7.7) * 0.35
  return smoothstep(-0.45, 0.75, n)
}

/** Local gust strength in [0, 1] from the travelling gust bands (twin of egWindGustAt). */
export function windGustAt(x: number, z: number): number {
  const px = x - windState.offset.x
  const pz = z - windState.offset.y
  const qa = windAlong(px, pz)
  const qc = windAcross(px, pz)
  let g = 0
  for (let i = 0; i < windState.gusts.length; i++) {
    const b = windState.gusts[i]
    if (b.z <= 0) continue
    const u = (qa - b.x - 24 * Math.sin(qc * 0.0071 + b.w)) / b.y
    const prof = Math.exp(-u * u * (u > 0 ? 2.6 : 0.55))
    const across = 0.5 + 0.3 * Math.sin(qc * 0.021 + b.w * 1.7) + 0.2 * Math.sin(qc * 0.047 + b.w * 3.1)
    g += b.z * prof * smoothstep(0.15, 0.75, across)
  }
  return Math.min(g, 1)
}

/**
 * Signed profile of the Inverted World travelling front at (x, z) (twin of egWindFrontAt):
 * uInvFront = (origin x, origin z, front radius m, amplitude); 0 without an event.
 * w > 0 gust front (sharp leading edge, long soft tail, patchy), w < 0 ghost wave.
 */
export function windFrontAt(x: number, z: number, lag: number): number {
  const f = worldUniforms.uInvFront.value
  if (f.w === 0) return 0
  const u = Math.hypot(x - f.x, z - f.y) - f.z + lag
  if (f.w > 0) {
    const k = u / 18
    const prof = Math.exp(-k * k * (k > 0 ? 2.8 : 0.12))
    const patchy = 0.72 + 0.28 * noise2(x * 0.021 + 4.1, z * 0.021 - 2.3)
    return f.w * prof * patchy
  }
  const k = u / 6.5
  return f.w * Math.exp(-k * k)
}

/** Stillness 0..1 at (x, z): global uInvGaze.z or the motionless patch uInvStill (twin of egWindStillAt). */
export function windStillAt(x: number, z: number): number {
  let s = worldUniforms.uInvGaze.value.z
  const p = worldUniforms.uInvStill.value
  if (p.w > 0) {
    const d = Math.hypot(x - p.x, z - p.y)
    s = Math.max(s, p.w * (1 - smoothstep(p.z * 0.6, p.z, d)))
  }
  return Math.min(1, Math.max(0, s))
}

/**
 * Writes the wind vector (xz) acting on a plant at (x, z) into out[0], out[1] and returns
 * the breeze wave value there (twin of egWindVector). `time` = sharedUniforms.uTime.
 */
export function windVector(x: number, z: number, phase: number, time: number, out: [number, number]): number {
  const dx = windState.direction.x
  const dz = windState.direction.y
  const wave = windWave(x + dx * phase * 1.6, z + dz * phase * 1.6)
  const gust = windGustAt(x, z)
  const s = windState.strength * (0.22 + 0.78 * wave) + gust * (0.3 + 0.7 * wave * wave) * 0.9
  let f1 = Math.sin(time * (1.7 + phase * 1.1) + phase * 6.2831 + wave * 3)
  let f2 = Math.sin(time * (3.9 + phase * 2.3) + phase * 17)
  let flutter = 0.18 + 0.08 * gust
  const inv = worldUniforms.uWorldState.value.z
  if (inv > 0) {
    const i1 = Math.sin(time * (0.62 + phase * 0.38) + phase * 6.2831 + wave * 2.2)
    const i2 = Math.sin(time * (2.3 + phase * 1.7) + phase * 23)
    f1 += (i1 - f1) * inv
    f2 += (i2 - f2) * inv
    flutter += (0.3 + 0.1 * gust - flutter) * inv
  }
  const along = s * (1 - flutter + flutter * f1)
  const across = s * (0.12 * f2 + 0.06 * f1)
  let wx = dx * along - dz * across
  let wz = dz * along + dx * across
  const fr = worldUniforms.uInvFront.value
  if (fr.w !== 0 || worldUniforms.uInvStill.value.w > 0 || worldUniforms.uInvGaze.value.z > 0) {
    const still = windStillAt(x, z)
    const front = windFrontAt(x, z, phase * 1.6)
    const rx = x - fr.x + 1e-4
    const rz = z - fr.y
    const rl = Math.hypot(rx, rz) || 1
    if (fr.w > 0) {
      const k = front * (1.15 + 0.2 * f1)
      wx = (wx + (rx / rl) * k) * (1 - still)
      wz = (wz + (rz / rl) * k) * (1 - still)
    } else {
      const calm = (1 - still) * Math.max(0, 1 + 0.9 * fr.w)
      wx = wx * calm - (rx / rl) * front
      wz = wz * calm - (rz / rl) * front
    }
  }
  out[0] = wx
  out[1] = wz
  return wave
}

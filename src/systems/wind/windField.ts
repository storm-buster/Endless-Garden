import { fastNoise2 as noise2 } from '../effects/fastNoise'
import { windState } from './windState'

/**
 * CPU twin of src/shaders/common/wind.glsl (egWindWave / egWindGustAt / egWindVector),
 * for particles simulated on the CPU, audio intensity, camera sway, tests…
 * Every constant and operation mirrors the GLSL; change both together.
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
 * Writes the wind vector (xz) acting on a plant at (x, z) into out[0], out[1] and returns
 * the breeze wave value there (twin of egWindVector). `time` = sharedUniforms.uTime.
 */
export function windVector(x: number, z: number, phase: number, time: number, out: [number, number]): number {
  const dx = windState.direction.x
  const dz = windState.direction.y
  const wave = windWave(x + dx * phase * 1.6, z + dz * phase * 1.6)
  const gust = windGustAt(x, z)
  const s = windState.strength * (0.22 + 0.78 * wave) + gust * (0.3 + 0.7 * wave * wave) * 0.9
  const f1 = Math.sin(time * (1.7 + phase * 1.1) + phase * 6.2831 + wave * 3)
  const f2 = Math.sin(time * (3.9 + phase * 2.3) + phase * 17)
  const flutter = 0.18 + 0.08 * gust
  const along = s * (1 - flutter + flutter * f1)
  const across = s * (0.12 * f2 + 0.06 * f1)
  out[0] = dx * along - dz * across
  out[1] = dz * along + dx * across
  return wave
}

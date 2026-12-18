import { WORLD } from '../../config/world'

/**
 * Deterministic 2D gradient noise — a bit-exact twin of `src/shaders/common/noise.glsl`.
 *
 * The integer hash uses only 32-bit multiply/xor/shift operations so JavaScript
 * (Math.imul) and GLSL ES 3.00 (uint arithmetic) produce identical lattice values.
 * The remaining float maths differs only by float32-vs-float64 rounding (~1e-6),
 * which keeps CPU-placed vegetation glued to the GPU-displaced terrain.
 *
 * If you change anything here, change the GLSL twin in exactly the same way.
 */

const SEED_MIX = Math.imul(WORLD.seed >>> 0, 0x9e3779b9) >>> 0
/** Shifts lattice coordinates positive before converting to uint (matches GLSL). */
const LATTICE_OFFSET = 65536

const S = 0.70710678
// 8 gradient directions, indexed by 3 hash bits (same order as EG_GRADS in GLSL)
const GX = [1, -1, 0, 0, S, -S, S, -S]
const GY = [0, 0, 1, -1, S, S, -S, -S]

/** 32-bit integer hash of two non-negative integer lattice coordinates. */
export function hash2(ix: number, iy: number): number {
  let h = (Math.imul(ix, 0x8da6b343) ^ Math.imul(iy, 0xd8163841) ^ SEED_MIX) >>> 0
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d) >>> 0
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b) >>> 0
  h ^= h >>> 16
  return h >>> 0
}

/** Hash → float in [0, 1). Uses the top 24 bits (exactly representable in float32). */
export function hashToUnit(h: number): number {
  return (h >>> 8) / 16777216
}

function gradDot(h: number, x: number, y: number): number {
  const i = (h >>> 13) & 7
  return GX[i] * x + GY[i] * y
}

/** 2D gradient noise in roughly [-1, 1]. */
export function noise2(x: number, y: number): number {
  const fx = Math.floor(x)
  const fy = Math.floor(y)
  const tx = x - fx
  const ty = y - fy
  const ix = fx + LATTICE_OFFSET
  const iy = fy + LATTICE_OFFSET
  const ux = tx * tx * tx * (tx * (tx * 6 - 15) + 10)
  const uy = ty * ty * ty * (ty * (ty * 6 - 15) + 10)
  const a = gradDot(hash2(ix, iy), tx, ty)
  const b = gradDot(hash2(ix + 1, iy), tx - 1, ty)
  const c = gradDot(hash2(ix, iy + 1), tx, ty - 1)
  const d = gradDot(hash2(ix + 1, iy + 1), tx - 1, ty - 1)
  const ab = a + (b - a) * ux
  const cd = c + (d - c) * ux
  return (ab + (cd - ab) * uy) * 1.4142135
}

/**
 * Fractal Brownian motion with a fixed rotation between octaves (reduces lattice
 * artefacts). Output is normalised to roughly [-1, 1].
 */
export function fbm2(x: number, y: number, octaves: number): number {
  let sum = 0
  let amp = 0.5
  let norm = 0
  let px = x
  let py = y
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(px, py)
    norm += amp
    const nx = 0.8 * px + 0.6 * py
    const ny = -0.6 * px + 0.8 * py
    px = nx * 2.02 + 19.19
    py = ny * 2.02 + 7.37
    amp *= 0.5
  }
  return sum / norm
}

/** Cheap value hash of a 2D position (any real numbers) → [0, 1). */
export function hash2D(x: number, y: number): number {
  return hashToUnit(hash2((Math.floor(x) + LATTICE_OFFSET) >>> 0, (Math.floor(y) + LATTICE_OFFSET) >>> 0))
}

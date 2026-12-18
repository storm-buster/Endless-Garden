import { WORLD } from '../../config/world'

/**
 * Faster drop-in twin of `noise2` (src/systems/terrain/noise.ts) for per-frame CPU
 * evaluation of the effects models. Same lattice hash, same gradient table and the
 * same floating-point operations in the same order, so results are bit-identical to
 * `noise2` (verified in tests/unit/effects-fireflies.test.ts) — and therefore to the
 * GLSL egNoise up to float32 rounding. The speed-up comes from staying in int32
 * (no uint32 → double conversions) and inlining the four corner hashes.
 */
const SEED_MIX = Math.imul(WORLD.seed >>> 0, 0x9e3779b9) | 0
const S = 0.70710678
const GX = new Float64Array([1, -1, 0, 0, S, -S, S, -S])
const GY = new Float64Array([0, 0, 1, -1, S, S, -S, -S])

function mix32(h: number): number {
  h ^= h >>> 16
  h = Math.imul(h, 0x7feb352d)
  h ^= h >>> 15
  h = Math.imul(h, 0x846ca68b)
  return h ^ (h >>> 16)
}

/** 2D gradient noise in roughly [-1, 1]; bit-identical to `noise2`. */
export function fastNoise2(x: number, y: number): number {
  const fx = Math.floor(x)
  const fy = Math.floor(y)
  const tx = x - fx
  const ty = y - fy
  const ix = fx + 65536
  const iy = fy + 65536
  const ux = tx * tx * tx * (tx * (tx * 6 - 15) + 10)
  const uy = ty * ty * ty * (ty * (ty * 6 - 15) + 10)
  const hx0 = Math.imul(ix, 0x8da6b343)
  const hx1 = Math.imul(ix + 1, 0x8da6b343)
  const hy0 = Math.imul(iy, 0xd8163841) ^ SEED_MIX
  const hy1 = Math.imul(iy + 1, 0xd8163841) ^ SEED_MIX
  const ga = (mix32(hx0 ^ hy0) >>> 13) & 7
  const gb = (mix32(hx1 ^ hy0) >>> 13) & 7
  const gc = (mix32(hx0 ^ hy1) >>> 13) & 7
  const gd = (mix32(hx1 ^ hy1) >>> 13) & 7
  const a = GX[ga] * tx + GY[ga] * ty
  const b = GX[gb] * (tx - 1) + GY[gb] * ty
  const c = GX[gc] * tx + GY[gc] * (ty - 1)
  const d = GX[gd] * (tx - 1) + GY[gd] * (ty - 1)
  const ab = a + (b - a) * ux
  const cd = c + (d - c) * ux
  return (ab + (cd - ab) * uy) * 1.4142135
}

/**
 * Lattice hash of two non-negative integers; the same bits as `hash2` (noise.ts) and
 * egHash2 (GLSL), returned as int32 (use `>>> 0` for the unsigned value).
 */
export function fastHash2(ix: number, iy: number): number {
  return mix32(Math.imul(ix, 0x8da6b343) ^ Math.imul(iy, 0xd8163841) ^ SEED_MIX)
}
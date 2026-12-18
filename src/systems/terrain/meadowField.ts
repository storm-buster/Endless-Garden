import { WORLD } from '../../config/world'
import { fbm2, hash2, hashToUnit, noise2 } from './noise'
import { SPECIES, SPECIES_COUNT } from './species'

/**
 * The meadow field — which flowers grow where. JS twin of `vgMeadow()` in
 * src/shaders/vegetation/meadowGlsl.ts (keep both in sync, line by line).
 *
 * Layers:
 *  1. climate (moisture, warmth) — ~600 m scale, valleys are moister. Each species
 *     prefers a climate point → regional colour gradients.
 *  2. patches — domain-warped Voronoi cells (~24 m). Every cell is a colony of one
 *     species, picked from the regional weights by the cell hash. Borders between
 *     cells blend softly (mixed ecotones) with a width that varies over the land.
 *  3. mixedness — ~220 m scale field: in mixed areas plants are picked from the
 *     regional mix (in small clusters, CPU only) instead of the patch species.
 *  4. density — clearings (~35 m), regional richness (~300 m), patch richness/cores.
 *
 * The GPU evaluates the same field per pixel to paint the distant meadow, so real
 * flowers and the painted colour field always agree.
 */
export const MEADOW = {
  /** Voronoi patch cell size (m) */
  cell: 24,
  warpFreq: 0.021,
  warpAmp: 11,
  /** spawn: the opening view gets a lush mixed foreground */
  spawnInner: 38,
  spawnOuter: 95,
  /** how far the spawn area's species weights are pulled toward SPAWN_MIX (0..1) */
  spawnMix: 0.85,
} as const

/**
 * Species area shares of the opening view (sum 1): every flower of the meadow shows up
 * in the first frame, with the warm reds and pinks leading.
 */
export const SPAWN_MIX: readonly number[] = [0.12, 0.2, 0.13, 0.15, 0.1, 0.1, 0.06, 0.08, 0.06]

export interface MeadowSample {
  /** species of the nearest patch cell */
  a: number
  /** species of the second-nearest patch cell */
  b: number
  /** probability of species b at this point (0 … 0.5, soft patch borders) */
  t: number
  /** probability of picking from the regional mix instead of the patch species */
  mixed: number
  /** flower density 0 … 1 */
  density: number
  /** climate */
  moist: number
  warm: number
  /** normalised regional species weights (sum 1) */
  weights: Float32Array
}

export function createMeadowSample(): MeadowSample {
  return { a: 0, b: 0, t: 0, mixed: 0, density: 0, moist: 0, warm: 0, weights: new Float32Array(SPECIES_COUNT) }
}

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v
}

/** 1 at the spawn point, fading to 0 between spawnInner and spawnOuter metres. */
export function spawnBias(x: number, z: number): number {
  const dx = x - WORLD.spawn.x
  const dz = z - WORLD.spawn.z
  return 1 - smoothstep(MEADOW.spawnInner, MEADOW.spawnOuter, Math.sqrt(dx * dx + dz * dz))
}

/** Climate (moisture, warmth) at a point; `h` is the terrain height there. */
export function meadowClimate(x: number, z: number, h: number, out: { moist: number; warm: number }): void {
  let moist = fbm2(x * 0.0016 + 5.3, z * 0.0016 - 2.1, 2) * 1.3 - clamp(h * 0.03, -0.55, 0.55)
  let warm = fbm2(x * 0.0013 - 7.7, z * 0.0013 + 3.9, 2) * 1.3
  const sb = spawnBias(x, z)
  moist += (0.1 - moist) * sb * 0.75
  warm += (0.32 - warm) * sb * 0.75
  out.moist = moist
  out.warm = warm
}

/** Regional species weights for a climate point, normalised to sum 1. */
export function speciesWeights(moist: number, warm: number, out: Float32Array): Float32Array {
  let sum = 0
  for (let s = 0; s < SPECIES_COUNT; s++) {
    const sp = SPECIES[s]
    const dm = moist - sp.moist
    const dw = warm - sp.warm
    const w = sp.weight * Math.exp(-(dm * dm + dw * dw) / (sp.spread * sp.spread)) + 0.004
    out[s] = w
    sum += w
  }
  const inv = 1 / sum
  for (let s = 0; s < SPECIES_COUNT; s++) out[s] *= inv
  return out
}

/** Weighted pick: index of the species whose CDF interval contains u ∈ [0, 1). */
export function pickSpecies(weights: ArrayLike<number>, u: number): number {
  let acc = 0
  for (let s = 0; s < SPECIES_COUNT - 1; s++) {
    acc += weights[s]
    if (u < acc) return s
  }
  return SPECIES_COUNT - 1
}

const LATTICE = 65536

/**
 * Samples the meadow field at (x, z); `h` = terrainHeight(x, z) (the caller usually
 * has it already). Writes into `out` (no allocation).
 */
export function sampleMeadow(x: number, z: number, h: number, out: MeadowSample): MeadowSample {
  meadowClimate(x, z, h, out)
  speciesWeights(out.moist, out.warm, out.weights)
  const sbw = spawnBias(x, z) * MEADOW.spawnMix
  if (sbw > 0) {
    for (let s = 0; s < SPECIES_COUNT; s++) out.weights[s] += (SPAWN_MIX[s] - out.weights[s]) * sbw
  }

  // domain-warped Voronoi patches
  const wx = noise2(x * MEADOW.warpFreq + 5.2, z * MEADOW.warpFreq + 1.3) * MEADOW.warpAmp
  const wz = noise2(x * MEADOW.warpFreq - 2.7, z * MEADOW.warpFreq + 9.1) * MEADOW.warpAmp
  const px = (x + wx) / MEADOW.cell
  const pz = (z + wz) / MEADOW.cell
  const cx = Math.floor(px)
  const cz = Math.floor(pz)
  let f1 = 1e9
  let f2 = 1e9
  let h1 = 0
  let h2 = 0
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const hc = hash2((cx + i + LATTICE) >>> 0, (cz + j + LATTICE) >>> 0)
      const ox = cx + i + 0.15 + 0.7 * ((hc & 0xffff) / 65536)
      const oz = cz + j + 0.15 + 0.7 * ((hc >>> 16) / 65536)
      const dx = ox - px
      const dz = oz - pz
      const d = Math.sqrt(dx * dx + dz * dz)
      if (d < f1) {
        f2 = f1
        h2 = h1
        f1 = d
        h1 = hc
      } else if (d < f2) {
        f2 = d
        h2 = hc
      }
    }
  }
  // species of the two nearest colonies (a second hash decorrelates them from the jitter)
  out.a = pickSpecies(out.weights, hashToUnit(hash2(h1 & 0xffffff, 7919)))
  out.b = pickSpecies(out.weights, hashToUnit(hash2(h2 & 0xffffff, 7919)))

  // border softness varies across the land (crisp colonies ↔ soft ecotones)
  const soft = noise2(x * 0.006 + 3.3, z * 0.006 - 8.8) * 0.5 + 0.5
  const border = 0.06 + 0.3 * soft
  out.t = out.a === out.b ? 0 : 0.5 * (1 - smoothstep(0, border, f2 - f1))

  // mixedness
  const sb = spawnBias(x, z)
  let mixed = smoothstep(0.42, 0.78, noise2(x * 0.0045 - 1.7, z * 0.0045 + 6.1) * 0.5 + 0.5) * 0.85
  mixed = Math.max(mixed, sb * 0.3)
  out.mixed = mixed

  // density
  const clearing = 0.25 + 0.75 * smoothstep(-0.5, 0.0, fbm2(x * 0.031 + 1.1, z * 0.031 - 4.4, 2))
  const region = 0.55 + 0.45 * smoothstep(-0.6, 0.2, fbm2(x * 0.0032 + 9.1, z * 0.0032 - 3.3, 2))
  const rich = 0.55 + 0.45 * ((h1 >>> 24) / 255)
  const core = 1 - 0.35 * smoothstep(0.25, 0.8, f1)
  const micro = 1 + 0.18 * noise2(x * 0.21 + 0.7, z * 0.21 - 3.1)
  const patchDensity = rich * core
  let density = clearing * region * (patchDensity + (0.85 - patchDensity) * mixed) * micro
  density = Math.max(density, sb * (0.78 + 0.12 * micro))
  out.density = clamp(density, 0, 1)
  return out
}

/** Grass character at a point: 0 = lush fresh green … 1 = dry straw. */
export function grassDryness(moist: number, x: number, z: number): number {
  const n = noise2(x * 0.045 + 4.4, z * 0.045 - 1.9)
  return clamp(0.42 - moist * 0.45 + n * 0.22, 0, 1)
}

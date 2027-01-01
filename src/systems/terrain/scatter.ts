import { CELL_COUNT, CELL_SIZE, CHUNK_SIZE, cellOfLocal } from './chunks'
import { createMeadowSample, pickSpecies, sampleMeadow } from './meadowField'
import { hash2, hash2D, hashToUnit } from './noise'
import { terrainHeight, terrainSlope } from './heightField'
import { landscapeHeight } from './landscape'
import { forestDensity } from '../mountain/ecosystem'
import { riverDistance, trailDistance } from '../mountain/highlandsLayout'

const slopeStep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
import { SPECIES, SPECIES_COUNT } from './species'

/**
 * Deterministic flower placement for one 32 m chunk (runs in the scatter worker).
 *
 * 1. The meadow field is sampled on a 1 m lattice (33×33) — species colonies, soft
 *    borders, regional mix and density, see meadowField.ts.
 * 2. Candidates on a jittered 0.3 m grid read their nearest lattice sample, pick a
 *    species (colony species, the neighbouring colony across soft borders, or — in
 *    mixed areas — the regional mix coherent over 1.5 m clusters) and survive with a
 *    probability proportional to meadow density × species density.
 * 3. Survivors get a transform (terrain height, yaw, a small lean, size within the
 *    species range) and a petal tint, and are grouped by 8 m cell (Morton order) so
 *    the streamer can query plants near the camera without scanning whole chunks.
 *
 * The same inputs always produce the same plants: the meadow is identical on every
 * visit and on every machine.
 */
export const CANDIDATE_SPACING = 0.3
/** Global plant density factor applied on top of SpeciesDef.density. */
export const BASE_FLOWER_DENSITY = 1.5
const LATTICE = 1
const LN = Math.round(CHUNK_SIZE / LATTICE) + 1
const OFF = 65536

export interface ChunkPlants {
  cx: number
  cz: number
  count: number
  /** species id per plant */
  species: Uint8Array
  /** column-major instance matrices (16 floats per plant) */
  matrices: Float32Array
  /** linear petal tint (3 floats per plant) */
  colors: Float32Array
  /**
   * Per-plant fade seed in [0, 1) — CPU twin of `egHash2D(egOrigin.xz * 7.13 + 3.7)` in
   * the flower material. Plants inside each cell are sorted by ascending seed (largest
   * visibility distance first), so culling can stop early.
   */
  seeds: Float32Array
  /** plants of cell c are [cellStart[c], cellStart[c+1]) */
  cellStart: Uint32Array
}

/** Visibility distance of a plant (twin of the flower material's per-plant cut). */
export function plantCutDistance(seed: number, thinStart: number, fadeEnd: number, thinExp: number): number {
  return Math.min(fadeEnd, thinStart * Math.pow(Math.max(seed, 1e-4), -thinExp))
}

function srgbToLinear(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
}

function hexToLinear(hex: string): [number, number, number] {
  const v = parseInt(hex.slice(1), 16)
  return [srgbToLinear(((v >> 16) & 255) / 255), srgbToLinear(((v >> 8) & 255) / 255), srgbToLinear((v & 255) / 255)]
}

const PETAL_LINEAR = SPECIES.map((s) => s.petals.map(hexToLinear))
const REF_HEIGHT = SPECIES.map((s) => (s.height[0] + s.height[1]) / 2)

/** Deterministic per-candidate random stream (integer hash of candidate index + salt). */
function rnd(ix: number, iz: number, salt: number): number {
  return hashToUnit(hash2((ix + OFF + salt * 7919) >>> 0, (iz + OFF + salt * 104729) >>> 0))
}

export function scatterChunk(cx: number, cz: number, densityScale: number): ChunkPlants {
  const x0 = cx * CHUNK_SIZE
  const z0 = cz * CHUNK_SIZE

  // 1. meadow lattice
  const n = LN * LN
  const latA = new Uint8Array(n)
  const latB = new Uint8Array(n)
  const latT = new Float32Array(n)
  const latMixed = new Float32Array(n)
  const latDensity = new Float32Array(n)
  const latW = new Float32Array(n * SPECIES_COUNT)
  const m = createMeadowSample()
  for (let j = 0; j < LN; j++) {
    for (let i = 0; i < LN; i++) {
      const x = x0 + i * LATTICE
      const z = z0 + j * LATTICE
      sampleMeadow(x, z, terrainHeight(x, z), m)
      const k = j * LN + i
      latA[k] = m.a
      latB[k] = m.b
      latT[k] = m.t
      latMixed[k] = m.mixed
      latDensity[k] = m.density
      latW.set(m.weights, k * SPECIES_COUNT)
    }
  }

  // per-species acceptance scale (plants per candidate at full meadow density)
  const candPerM2 = 1 / (CANDIDATE_SPACING * CANDIDATE_SPACING)
  const accept = SPECIES.map((s) => (s.density * BASE_FLOWER_DENSITY * densityScale) / candPerM2)

  // 2. candidates
  const steps = Math.round(CHUNK_SIZE / CANDIDATE_SPACING)
  const gx0 = Math.round(x0 / CANDIDATE_SPACING)
  const gz0 = Math.round(z0 / CANDIDATE_SPACING)
  const tmpSpecies: number[] = []
  const tmpX: number[] = []
  const tmpZ: number[] = []
  const tmpCell: number[] = []
  const tmpR: number[] = []
  const w = new Float32Array(SPECIES_COUNT)
  for (let j = 0; j < steps; j++) {
    for (let i = 0; i < steps; i++) {
      const gx = gx0 + i
      const gz = gz0 + j
      const x = (gx + 0.5 + (rnd(gx, gz, 1) - 0.5) * 0.9) * CANDIDATE_SPACING
      const z = (gz + 0.5 + (rnd(gx, gz, 2) - 0.5) * 0.9) * CANDIDATE_SPACING
      const lx = x - x0
      const lz = z - z0
      if (lx < 0 || lz < 0 || lx >= CHUNK_SIZE || lz >= CHUNK_SIZE) continue
      const li = Math.min(LN - 1, Math.round(lx / LATTICE))
      const lj = Math.min(LN - 1, Math.round(lz / LATTICE))
      const k = lj * LN + li
      const density = latDensity[k]
      if (density <= 0.001) continue
      let s: number
      if (rnd(gx, gz, 3) < latMixed[k]) {
        // regional mix, coherent over ~1.5 m clusters
        const ccx = Math.floor(x / 1.5)
        const ccz = Math.floor(z / 1.5)
        for (let q = 0; q < SPECIES_COUNT; q++) w[q] = latW[k * SPECIES_COUNT + q]
        s = pickSpecies(w, rnd(ccx, ccz, 4) * 0.85 + rnd(gx, gz, 5) * 0.15)
      } else {
        s = rnd(gx, gz, 6) < latT[k] ? latB[k] : latA[k]
      }
      if (rnd(gx, gz, 7) >= density * accept[s]) continue
      tmpSpecies.push(s)
      tmpX.push(x)
      tmpZ.push(z)
      tmpCell.push(cellOfLocal(lx, lz))
      tmpR.push(hash2((gx + OFF) >>> 0, (gz + OFF + 31337) >>> 0))
    }
  }

  // 3. group by cell (sorted by fade seed inside each cell) and build transforms
  const count = tmpSpecies.length
  const tmpSeed = new Float64Array(count)
  for (let p = 0; p < count; p++) {
    const fx = Math.fround(tmpX[p])
    const fz = Math.fround(tmpZ[p])
    tmpSeed[p] = hash2D(fx * 7.13 + 3.7, fz * 7.13 + 3.7)
  }
  const order = Array.from({ length: count }, (_, i) => i)
  order.sort((a, b) => tmpCell[a] - tmpCell[b] || tmpSeed[a] - tmpSeed[b])
  const cellStart = new Uint32Array(CELL_COUNT + 1)
  for (let p = 0; p < count; p++) cellStart[tmpCell[p] + 1]++
  for (let c = 0; c < CELL_COUNT; c++) cellStart[c + 1] += cellStart[c]
  const species = new Uint8Array(count)
  const matrices = new Float32Array(count * 16)
  const colors = new Float32Array(count * 3)
  const seeds = new Float32Array(count)
  for (let o = 0; o < count; o++) {
    const p = order[o]
    seeds[o] = tmpSeed[p]
    const s = tmpSpecies[p]
    const sp = SPECIES[s]
    const h = tmpR[p]
    const r1 = hashToUnit(hash2(h, 11))
    const r2 = hashToUnit(hash2(h, 12))
    const r3 = hashToUnit(hash2(h, 13))
    const r4 = hashToUnit(hash2(h, 14))
    const r5 = hashToUnit(hash2(h, 15))
    const x = tmpX[p]
    const z = tmpZ[p]
    const y = terrainHeight(x, z) - 0.01
    // Phase 7A.1: flowers thin out on steep mountain ground (20°→35°, sparse to 50°); the
    // garden core (landscape layer exactly 0) skips the slope evaluation entirely
    const sl = landscapeHeight(x, z) === 0 ? 0 : terrainSlope(x, z)
    // mountain forests are not flower meadows: garden flowers thin out under the trees
    const fd = sl === 0 ? 0 : forestDensity(x, z, y, sl)
    // none under the river water or on the trodden trail
    const wet = sl !== 0 && (riverDistance(x, z) < 1 || trailDistance(x, z) < 1.2)
    const keep = wet ? 0.03 : Math.max(0.03, (1 - 0.85 * slopeStep(0.06, 0.18, sl) - 0.15 * slopeStep(0.18, 0.357, sl)) * (1 - 0.85 * fd))
    const height = sp.height[0] + (sp.height[1] - sp.height[0]) * (r1 * 0.75 + r2 * 0.25)
    const sc = (height / REF_HEIGHT[s]) * keep
    const yaw = r3 * Math.PI * 2
    const tilt = (r4 - 0.5) * 0.22
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const ct = Math.cos(tilt)
    const st = Math.sin(tilt)
    const e = o * 16
    // column-major T · Ry(yaw) · Rx(tilt) · S
    matrices[e] = cy * sc
    matrices[e + 1] = 0
    matrices[e + 2] = -sy * sc
    matrices[e + 3] = 0
    matrices[e + 4] = sy * st * sc
    matrices[e + 5] = ct * sc
    matrices[e + 6] = cy * st * sc
    matrices[e + 7] = 0
    matrices[e + 8] = sy * ct * sc
    matrices[e + 9] = -st * sc
    matrices[e + 10] = cy * ct * sc
    matrices[e + 11] = 0
    matrices[e + 12] = x
    matrices[e + 13] = y
    matrices[e + 14] = z
    matrices[e + 15] = 1
    // petal tint: weighted variant + gentle per-plant variation
    const vw = sp.variantWeights
    const vi = r5 < vw[0] ? 0 : r5 < vw[0] + vw[1] ? 1 : 2
    const base = PETAL_LINEAR[s][vi]
    const bright = 0.9 + 0.2 * r2
    const warm = (r1 - 0.5) * 0.06
    colors[o * 3] = base[0] * bright * (1 + warm)
    colors[o * 3 + 1] = base[1] * bright
    colors[o * 3 + 2] = base[2] * bright * (1 - warm)
    species[o] = s
  }
  return { cx, cz, count, species, matrices, colors, seeds, cellStart }
}

/** Cell index → world-space cell rectangle origin inside chunk (cx, cz). */
export function cellOrigin(cx: number, cz: number, ix: number, iz: number): [number, number] {
  return [cx * CHUNK_SIZE + ix * CELL_SIZE, cz * CHUNK_SIZE + iz * CELL_SIZE]
}

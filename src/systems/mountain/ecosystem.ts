import { noise2, hash2, hashToUnit } from '../terrain/noise'
import { LS } from '../terrain/landscape'
import { terrainHeight, terrainSlope } from '../terrain/heightField'
import { clearingFactor } from './highlandsLayout'
import { RIVER, RIVER_FALL_INDEX, SHELVES } from '../terrain/landscape'

/**
 * Phase 7A.3 — the mountain ecosystem of the Celestial Peaks.
 *
 * One deterministic forest mask (forestDensity) drives every distance band: the instanced
 * trees near the camera, the simplified far trees and the canopy tint the terrain paints to
 * the horizon (ECO_GLSL, line-for-line twin). Zones follow terrain height with a wandering
 * tree line:  A foothills < 150 m · B forest 150–350 m · C subalpine 350–550 m ·
 * D frozen highlands 550–750 m · E summit above.
 */

const sm = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** forest density [0, 1] at a ground point (height y, slope = 1 - normal.y) */
export function forestDensity(x: number, z: number, y: number, slope: number): number {
  const north = sm(450, 900, LS.cz - z)
  if (north <= 0) return 0
  // forest masses, clearings and small groups (two scales)
  const m = 0.75 * noise2(x * 0.0032 + 5.1, z * 0.0032 - 2.7) + 0.25 * noise2(x * 0.011 - 1.3, z * 0.011 + 7.9)
  const mass = sm(-0.3, 0.15, m)
  // a wandering tree line, thinning through the subalpine zone
  const tl = 600 + 70 * noise2(x * 0.002 + 9.2, z * 0.002 + 3.4)
  const alt = sm(28, 60, y) * (1 - sm(tl - 260, tl, y))
  // gentle to steep slopes (full to ~35 deg, none beyond ~58 deg: cliffs stay bare)
  const sl = 1 - sm(0.18, 0.47, slope)
  return north * mass * alt * sl * clearingFactor(x, z)
}

/** GLSL twin of forestDensity (needs vgNoise) */
export const ECO_GLSL = /* glsl */ `
float vgForestDensity(vec2 xz, float y, float slope) {
  float north = smoothstep(450.0, 900.0, ${LS.cz.toFixed(3)} - xz.y);
  if (north <= 0.0) return 0.0;
  float m = 0.75 * vgNoise(xz * 0.0032 + vec2(5.1, -2.7)) + 0.25 * vgNoise(xz * 0.011 + vec2(-1.3, 7.9));
  float mass = smoothstep(-0.3, 0.15, m);
  float tl = 600.0 + 70.0 * vgNoise(xz * 0.002 + vec2(9.2, 3.4));
  float alt = smoothstep(28.0, 60.0, y) * (1.0 - smoothstep(tl - 260.0, tl, y));
  float sl = 1.0 - smoothstep(0.18, 0.47, slope);
  float clr = smoothstep(2.0, 9.0, egTrailDistance(xz));
  ${SHELVES.map((s) => `clr *= clamp((length(xz - vec2(${s[0].toFixed(1)}, ${s[1].toFixed(1)})) - ${(s[2] * 0.9).toFixed(1)}) / 40.0, 0.0, 1.0);`).join('\n  ')}
  return north * mass * alt * sl * clr;
}
`

export interface TreeInstance {
  x: number
  y: number
  z: number
  /** height (m) */
  h: number
  yaw: number
  /** variant index (0 tall pine, 1 fir, 2 spruce, 3 young pine, 4 wind-shaped, 5 broadleaf) */
  v: number
  /** colour jitter [0, 1) */
  c: number
}

export interface RockInstance {
  x: number
  y: number
  z: number
  /** size (m) */
  s: number
  yaw: number
  v: number
  /** 1 = at high altitude (snow cap) */
  c: number
  /** vertical scale (< 1: flat, layered slabs) */
  sy?: number
}

export const TREE_CELL = 16
export const FAR_CELL = 56
export const ROCK_CELL = 18

/** Veil Falls: lip, gorge-wall and pool formations, laid out along the actual fall line */
const FALL_L = RIVER[RIVER_FALL_INDEX]!
const FALL_F = RIVER[RIVER_FALL_INDEX + 1]!
export const FALLS_MID = [(FALL_L.x + FALL_F.x) / 2, (FALL_L.z + FALL_F.z) / 2] as const
function fallsRocks(): (readonly [number, number, number, number])[] {
  const fl = Math.hypot(FALL_F.x - FALL_L.x, FALL_F.z - FALL_L.z)
  const ux = (FALL_F.x - FALL_L.x) / fl
  const uz = (FALL_F.z - FALL_L.z) / fl
  const W = FALL_L.w * 0.86
  const P = (along: number, side: number, s: number, sy: number) => [FALL_L.x + ux * along - uz * side, FALL_L.z + uz * along + ux * side, s, sy] as const
  const pw = FALL_F.w
  return [
    // the lip: flat slabs framing the edge, small stones splitting the streams
    P(-3.0, -(W + 3.0), 3.0, 0.5),
    P(-3.5, W + 3.2, 3.4, 0.45),
    P(-6.0, -(W + 6.0), 3.0, 0.7),
    P(-0.8, -1.5, 1.1, 0.6),
    P(-0.6, 2.1, 0.9, 0.7),
    // (no boulders on the near-vertical gorge walls: any stone there overhangs the drop)
    // the receiving pool: banks, gravel and partly submerged stones
    P(fl + 9, -pw * 0.78, 2.6, 0.7),
    P(fl + 11, pw * 0.82, 3.2, 0.6),
    P(fl + 3.5, -pw * 0.92, 2.0, 0.8),
    P(fl + 2, pw * 0.96, 2.4, 0.75),
    P(fl + 6, 4.5, 1.2, 0.7),
    P(fl + 8.5, -3.2, 0.9, 0.8),
    P(fl + 15, pw * 0.6, 1.6, 0.8),
    P(fl + 18, -pw * 0.55, 1.3, 0.9),
    P(fl + 21, pw * 0.4, 0.8, 0.8),
  ]
}

/** hand-placed rock formations: x, z, size (m), vertical scale */
const FEATURE_ROCKS: readonly (readonly [number, number, number, number])[] = [
  ...fallsRocks(),
  [705, -1925, 5.5, 1], // Skyglass Meadow edges
  [585, -1905, 6.5, 1],
  [610, -1790, 4, 1],
  [1052, -1080, 4, 1], // trail outcrops
  [1030, -1190, 5.5, 1],
  [815, -1330, 4.5, 1],
  [760, -1700, 6, 1],
  [480, -2100, 7, 1], // the high viewpoint
  [455, -2140, 4.5, 1],
]

/** trees of one 16 m cell (3 candidates) — deterministic, cached by the streamer */
export function treesInCell(ix: number, iz: number, out: TreeInstance[]): void {
  for (let k = 0; k < 3; k++) {
    const h0 = hash2((ix + 70000) >>> 0, ((iz + 70000) * 3 + k) >>> 0)
    const x = (ix + hashToUnit(h0)) * TREE_CELL
    const z = (iz + hashToUnit(hash2(h0, 1))) * TREE_CELL
    if (LS.cz - z < 450) continue
    const y = terrainHeight(x, z)
    if (y < 28) continue
    const slope = terrainSlope(x, z)
    const d = forestDensity(x, z, y, slope)
    const r = hashToUnit(hash2(h0, 2))
    if (r >= d) continue
    out.push(makeTree(x, y, z, h0, r / Math.max(d, 1e-3)))
  }
  // the middle layer: saplings and young trees under and around the canopy
  for (let k = 3; k < 5; k++) {
    const h0 = hash2((ix + 70000) >>> 0, ((iz + 70000) * 3 + k + 11) >>> 0)
    const x = (ix + hashToUnit(h0)) * TREE_CELL
    const z = (iz + hashToUnit(hash2(h0, 1))) * TREE_CELL
    if (LS.cz - z < 450) continue
    const y = terrainHeight(x, z)
    if (y < 28 || y > 520) continue
    const d = forestDensity(x, z, y, terrainSlope(x, z))
    if (hashToUnit(hash2(h0, 2)) >= d * 0.6) continue
    const t = makeTree(x, y, z, h0, 0.5)
    t.v = y < 150 && hashToUnit(hash2(h0, 7)) < 0.35 ? 5 : 3
    t.h = 1.3 + 2.6 * hashToUnit(hash2(h0, 8))
    t.y = y - 0.08
    out.push(t)
  }
}

/** one simplified tree for a 56 m far cell (stands for the forest mass there) */
export function farTreeInCell(ix: number, iz: number): TreeInstance | null {
  const h0 = hash2((ix + 90000) >>> 0, (iz + 90000) >>> 0)
  const x = (ix + 0.15 + 0.7 * hashToUnit(h0)) * FAR_CELL
  const z = (iz + 0.15 + 0.7 * hashToUnit(hash2(h0, 1))) * FAR_CELL
  if (LS.cz - z < 450) return null
  const y = terrainHeight(x, z)
  if (y < 28) return null
  const d = forestDensity(x, z, y, terrainSlope(x, z))
  if (hashToUnit(hash2(h0, 2)) >= d) return null
  const t = makeTree(x, y, z, h0, 0.5)
  t.h *= 1.35
  return t
}

function makeTree(x: number, y: number, z: number, h0: number, rel: number): TreeInstance {
  const r3 = hashToUnit(hash2(h0, 3))
  const r4 = hashToUnit(hash2(h0, 4))
  let v: number
  let h: number
  if (y < 150) {
    // mixed foothill woods: pines with groups of broadleaf trees
    v = r3 < 0.34 ? 0 : r3 < 0.52 ? 3 : r3 < 0.68 ? 2 : r3 < 0.8 ? 1 : 5
    h = v === 5 ? 7 + 7 * r4 : 6 + 10 * r4
  } else if (y < 350) {
    v = r3 < 0.35 ? 0 : r3 < 0.7 ? 1 : 2
    h = 10 + 12 * r4
  } else if (y < 550) {
    v = r3 < 0.55 ? 4 : r3 < 0.8 ? 3 : 2
    h = 4 + 6 * r4
  } else {
    v = 4
    h = 3 + 3 * r4
  }
  // trees at the forest margin (density barely passed) are smaller
  h *= 0.75 + 0.25 * (1 - Math.min(1, rel))
  return { x, y: y - 0.3 - 0.025 * h, z, h, yaw: hashToUnit(hash2(h0, 5)) * Math.PI * 2, v, c: hashToUnit(hash2(h0, 6)) }
}

/** rocks of one 18 m cell: clustered, more on steep and high ground, sizes mostly small */
export function rocksInCell(ix: number, iz: number, out: RockInstance[]): void {
  // hand-placed formations (Veil Falls gorge, meadow edges, trail outcrops) in this cell
  for (const f of FEATURE_ROCKS) {
    if (Math.floor(f[0] / ROCK_CELL) !== ix || Math.floor(f[1] / ROCK_CELL) !== iz) continue
    const s = f[2]
    const sy = f[3]
    // grounded on the lowest terrain under its whole footprint (two rings), then embedded
    let y = terrainHeight(f[0], f[1])
    for (let k = 0; k < 12; k++) {
      const an = (k / 6) * Math.PI + (k >= 6 ? 0.5 : 0)
      const rr = (k < 6 ? 0.6 : 1.3) * s
      y = Math.min(y, terrainHeight(f[0] + Math.cos(an) * rr, f[1] + Math.sin(an) * rr))
    }
    out.push({ x: f[0], y: y - 0.3 * s * sy, z: f[1], s, sy, yaw: f[0] * 0.37 + f[1] * 0.11, v: ((Math.floor(f[0] + f[1]) % 6) + 6) % 6, c: y > 520 ? 1 : 0 })
  }
  const h0 = hash2((ix + 50000) >>> 0, (iz + 50000) >>> 0)
  const x = (ix + hashToUnit(h0)) * ROCK_CELL
  const z = (iz + hashToUnit(hash2(h0, 1))) * ROCK_CELL
  const north = sm(420, 820, LS.cz - z)
  if (north <= 0) return
  // the falls gorge has its own composed formations
  if (Math.hypot(x - FALLS_MID[0], z - FALLS_MID[1]) < 45) return
  const y = terrainHeight(x, z)
  if (y < 25) return
  const slope = terrainSlope(x, z)
  const cluster = sm(-0.1, 0.5, noise2(x * 0.012 + 3.3, z * 0.012 - 6.1))
  const p = north * cluster * (0.18 + 0.6 * sm(0.08, 0.3, slope)) * (1 - sm(0.45, 0.6, slope)) * clearingFactor(x, z)
  if (hashToUnit(hash2(h0, 2)) >= p) return
  const r = hashToUnit(hash2(h0, 3))
  const s = 0.5 + 7.5 * r * r * r * r
  const yaw = hashToUnit(hash2(h0, 4)) * Math.PI * 2
  const v = Math.floor(hashToUnit(hash2(h0, 5)) * 6)
  const c = y > 520 ? 1 : 0
  // grounded on the lowest point of its footprint (slopes), then sunk a little
  const fr = 0.7 * s
  const yMin = Math.min(y, terrainHeight(x + fr, z), terrainHeight(x - fr, z), terrainHeight(x, z + fr), terrainHeight(x, z - fr))
  out.push({ x, y: yMin - 0.22 * s, z, s, yaw, v, c })
  // fragments around a large stone
  if (s > 2.5) {
    for (let k = 0; k < 3; k++) {
      const a = hashToUnit(hash2(h0, 10 + k)) * Math.PI * 2
      const d = s * (0.9 + 0.8 * hashToUnit(hash2(h0, 20 + k)))
      const fx = x + Math.cos(a) * d
      const fz = z + Math.sin(a) * d
      const fs = 0.3 + 0.5 * hashToUnit(hash2(h0, 30 + k)) * s * 0.3
      out.push({ x: fx, y: terrainHeight(fx, fz) - 0.3 * fs, z: fz, s: fs, yaw: a * 3.1, v: (v + k + 1) % 6, c })
    }
  }
}

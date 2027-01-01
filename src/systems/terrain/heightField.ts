import { Vector3 } from 'three'
import { fbm2, noise2 } from './noise'
import { landscapeHeight } from './landscape'
import { bridgeDeckAt } from '../mountain/highlandsLayout'
import { POND, TREE, smooth01 } from '../tree/treeLayout'
import { CH, CHAPEL, chapelPadDistance, worldToChapel } from '../chapel/chapelLayout'

/**
 * The single source of truth for the shape of the land — twin of
 * `egTerrainHeight()` in `src/shaders/common/terrain.glsl`.
 *
 * Layers (largest first):
 *  - broad hills that form layered silhouettes on the horizon (~1.1 km wavelength)
 *  - rolling meadow swells (~240 m)
 *  - gentle undulations (~48 m)
 *  - micro relief (~8 m)
 *  - the Tree of Eternity's pond basin (treeTerrainShape, only inside the pond)
 *
 * Slopes stay below ~15° so the meadow always feels calm and walkable.
 */
export function baseTerrainHeight(x: number, z: number): number {
  let h = 0
  h += 30.0 * fbm2(x * 0.0011 + 11.3, z * 0.0011 - 7.1, 3)
  h += 10.0 * fbm2(x * 0.0048 - 3.7, z * 0.0048 + 5.9, 3)
  h += 1.4 * fbm2(x * 0.021 + 8.1, z * 0.021 + 2.3, 2)
  h += 0.16 * noise2(x * 0.13 + 1.7, z * 0.13 - 4.2)
  // Phase 7A regional landforms (exactly 0 around the tree, pond, chapel, path and spawn,
  // so TREE_SITE and CHAPEL_FLOOR below are unchanged)
  h += landscapeHeight(x, z, h)
  return h
}

function computeTreeSite(): { ground: number; water: number; bed: number } {
  const ground = baseTerrainHeight(TREE.x, TREE.z)
  let rim = Infinity
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2
    rim = Math.min(rim, baseTerrainHeight(POND.x + Math.cos(a) * POND.radius, POND.z + Math.sin(a) * POND.radius))
  }
  // the water stays below the lowest point of the rim, so it never spills over the land
  const water = rim - 0.3
  return { ground, water, bed: water - 1.25 }
}

/** Tree of Eternity site: trunk ground level, pond water level and basin bed level (m). */
export const TREE_SITE = computeTreeSite()

/**
 * The pond basin: inside the pond the land eases toward a flat bed (twin of
 * egTreeTerrainShape in systems/tree/treeGlsl.ts). Identity outside the pond.
 */
export function treeTerrainShape(x: number, z: number, h: number): number {
  const dx = x - POND.x
  const dz = z - POND.z
  const d2 = dx * dx + dz * dz
  if (d2 >= POND.radius * POND.radius) return h
  const m = 1 - smooth01(POND.radius * 0.42, POND.radius, Math.sqrt(d2))
  return h + (TREE_SITE.bed - h) * m
}

export function terrainHeight(x: number, z: number): number {
  const h = chapelTerrainShape(x, z, treeTerrainShape(x, z, baseTerrainHeight(x, z))) + chapelSteps(x, z)
  // CPU only (walking): the Eldervale bridge deck over the river
  return Math.max(h, bridgeDeckAt(x, z))
}

function computeChapelFloor(): number {
  let m = -Infinity
  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 8; j++) {
      const u = CH.pad.u0 + ((CH.pad.u1 - CH.pad.u0) * i) / 10
      const v = CH.pad.v0 + ((CH.pad.v1 - CH.pad.v0) * j) / 8
      m = Math.max(m, baseTerrainHeight(CHAPEL.x + u * CHAPEL.ax + v * CHAPEL.px, CHAPEL.z + u * CHAPEL.az + v * CHAPEL.pz))
    }
  }
  return m + 0.25
}

/** Chapel of Eternal Silence: floor level (m). The pad only ever raises the land. */
export const CHAPEL_FLOOR = computeChapelFloor()

/**
 * The chapel's building pad (twin of egChapelTerrainShape in systems/chapel/chapelGlsl.ts):
 * flat at CHAPEL_FLOOR under the building, easing back into the meadow over 7 m.
 */
export function chapelTerrainShape(x: number, z: number, h: number): number {
  const dx = x - CHAPEL.x
  const dz = z - CHAPEL.z
  if (dx * dx + dz * dz > 70 * 70) return h
  const l = worldToChapel(x, z)
  const d = chapelPadDistance(l.u, l.v)
  if (d >= 7) return h
  const m = 1 - smooth01(0, 7, d)
  return Math.max(h, h + (CHAPEL_FLOOR - h) * m)
}

/** CPU only (walking): the altar's three steps inside the chapel (the GPU floor stays flat). */
export function chapelSteps(x: number, z: number): number {
  const dx = x - CHAPEL.x
  const dz = z - CHAPEL.z
  if (dx * dx + dz * dz > 40 * 40) return 0
  const l = worldToChapel(x, z)
  if (Math.abs(l.v) > CH.altar.v || l.u < CH.altar.u0 || l.u > CH.inBack) return 0
  const a = CH.altar.u0
  return 0.3 * smooth01(a - 0.1, a + 0.1, l.u) + 0.3 * smooth01(a + 0.7, a + 0.9, l.u) + 0.3 * smooth01(a + 1.5, a + 1.7, l.u)
}

const EPS = 0.75

/** Unit surface normal by central differences (same epsilon as the GLSL twin). */
export function terrainNormal(x: number, z: number, out: Vector3 = new Vector3()): Vector3 {
  const hl = terrainHeight(x - EPS, z)
  const hr = terrainHeight(x + EPS, z)
  const hd = terrainHeight(x, z - EPS)
  const hu = terrainHeight(x, z + EPS)
  return out.set(hl - hr, 2 * EPS, hd - hu).normalize()
}

/** Terrain slope in [0, 1] (0 = flat, 1 = vertical). */
export function terrainSlope(x: number, z: number): number {
  const n = terrainNormal(x, z, _n)
  return 1 - n.y
}

const _n = new Vector3()

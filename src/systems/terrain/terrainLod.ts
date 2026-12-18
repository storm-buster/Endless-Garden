/**
 * CDLOD terrain selection (Strugar, "Continuous Distance-Dependent Level of Detail").
 *
 * The terrain is drawn as instanced square patches of PATCH×PATCH quads. A node at
 * level l has size `nodeSize0 · 2^l` and vertex spacing `spacing0 · 2^l`. A node is
 * subdivided while it intersects the circle of radius `ranges[l-1]` around the camera,
 * so every leaf at level l lies entirely beyond ranges[l-1].
 *
 * In the vertex shader, vertices of a level-l patch morph onto the level-(l+1) grid
 * as their distance goes from `morphStart[l]` to `ranges[l]` (= morph end). With
 * ranges[l] ≥ 4·nodeSize(l) and morphStart ≥ (0.5 + √2/ρ)·range, neighbouring leaves
 * differ by at most one level and meet exactly on their shared edges: no cracks, no
 * skirts, no popping. Distances are horizontal (xz), both here and in the shader.
 */
export const TERRAIN_PATCH = 16

export interface TerrainLodConfig {
  /** vertex spacing of level 0 (m) */
  spacing0: number
  /** node size of level 0 (m) = spacing0 · TERRAIN_PATCH */
  nodeSize0: number
  levels: number
  /** LOD range (m) per level: leaves of level l lie within ranges[l] */
  ranges: number[]
  /** morph start distance per level */
  morphStart: number[]
}

/**
 * @param spacing0   level-0 vertex spacing (m)
 * @param minExtent  terrain must reach at least this far in every direction (m)
 * @param rho        ranges[0] / nodeSize0 (≥ 4)
 * @param morphRatio morph start as a fraction of each range
 */
export function createTerrainLodConfig(spacing0: number, minExtent: number, rho = 4, morphRatio = 0.87): TerrainLodConfig {
  const nodeSize0 = spacing0 * TERRAIN_PATCH
  const ranges: number[] = []
  const morphStart: number[] = []
  let r = nodeSize0 * rho
  ranges.push(r)
  while (r < minExtent) {
    r *= 2
    ranges.push(r)
  }
  for (const range of ranges) morphStart.push(range * morphRatio)
  // the top level has no coarser level to morph into
  morphStart[ranges.length - 1] = 1e9
  return { spacing0, nodeSize0, levels: ranges.length, ranges, morphStart }
}

export interface TerrainSelection {
  /** packed nodes: x0, z0, size, level (4 floats per node) */
  near: Float32Array
  nearCount: number
  far: Float32Array
  farCount: number
}

export function createTerrainSelection(capacity = 4096): TerrainSelection {
  return { near: new Float32Array(capacity * 4), nearCount: 0, far: new Float32Array(capacity * 4), farCount: 0 }
}

function rectMinDist(px: number, pz: number, x0: number, z0: number, size: number): number {
  const x1 = x0 + size
  const z1 = z0 + size
  const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0
  const dz = pz < z0 ? z0 - pz : pz > z1 ? pz - z1 : 0
  return Math.sqrt(dx * dx + dz * dz)
}

/**
 * Selects the leaf nodes around (camX, camZ). Leaves within `nearRadius` go to
 * `sel.near` without frustum culling (they cast shadows and may be needed behind the
 * camera); others are tested with `visible(x0, z0, size)` and go to `sel.far`.
 */
export function selectTerrainNodes(
  cfg: TerrainLodConfig,
  camX: number,
  camZ: number,
  nearRadius: number,
  visible: (x0: number, z0: number, size: number) => boolean,
  sel: TerrainSelection,
): void {
  sel.nearCount = 0
  sel.farCount = 0
  const top = cfg.levels - 1
  const topSize = cfg.nodeSize0 * 2 ** top
  const extent = cfg.ranges[top]
  const i0 = Math.floor((camX - extent) / topSize)
  const i1 = Math.floor((camX + extent) / topSize)
  const j0 = Math.floor((camZ - extent) / topSize)
  const j1 = Math.floor((camZ + extent) / topSize)
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const x0 = i * topSize
      const z0 = j * topSize
      if (rectMinDist(camX, camZ, x0, z0, topSize) > extent) continue
      visit(cfg, camX, camZ, nearRadius, visible, sel, x0, z0, topSize, top)
    }
  }
}

function push(arr: Float32Array, count: number, x0: number, z0: number, size: number, level: number): Float32Array {
  let a = arr
  if ((count + 1) * 4 > a.length) {
    const grown = new Float32Array(a.length * 2)
    grown.set(a)
    a = grown
  }
  const o = count * 4
  a[o] = x0
  a[o + 1] = z0
  a[o + 2] = size
  a[o + 3] = level
  return a
}

function visit(
  cfg: TerrainLodConfig,
  camX: number,
  camZ: number,
  nearRadius: number,
  visible: (x0: number, z0: number, size: number) => boolean,
  sel: TerrainSelection,
  x0: number,
  z0: number,
  size: number,
  level: number,
): void {
  const d = rectMinDist(camX, camZ, x0, z0, size)
  // whole subtree outside the view and beyond the shadow radius → skip
  if (d > nearRadius && !visible(x0, z0, size)) return
  if (level > 0 && d < cfg.ranges[level - 1]) {
    const h = size * 0.5
    visit(cfg, camX, camZ, nearRadius, visible, sel, x0, z0, h, level - 1)
    visit(cfg, camX, camZ, nearRadius, visible, sel, x0 + h, z0, h, level - 1)
    visit(cfg, camX, camZ, nearRadius, visible, sel, x0, z0 + h, h, level - 1)
    visit(cfg, camX, camZ, nearRadius, visible, sel, x0 + h, z0 + h, h, level - 1)
    return
  }
  if (d <= nearRadius) {
    sel.near = push(sel.near, sel.nearCount, x0, z0, size, level)
    sel.nearCount++
  } else {
    sel.far = push(sel.far, sel.farCount, x0, z0, size, level)
    sel.farCount++
  }
}

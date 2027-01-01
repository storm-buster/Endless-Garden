import { LS } from '../terrain/landscape'
import { ROCK_CELL, TREE_CELL, rocksInCell, treesInCell, type RockInstance, type TreeInstance } from './ecosystem'
import { collideVillage } from './highlandsLayout'

/**
 * Walking collision with the alpine trunks and the larger boulders: a local query of the
 * 3 x 3 placement cells around the walker (same deterministic placement as the meshes,
 * small bounded cache). Small rocks stay walk-over; footprints are slightly smaller than
 * the visible rock, so there are no invisible walls.
 */
const trees = new Map<number, TreeInstance[]>()
const rocks = new Map<number, RockInstance[]>()
const key = (ix: number, iz: number) => (ix + 32768) * 65536 + (iz + 32768)

type Walker = { x: number; z: number; vx: number; vz: number }

function push(s: Walker, cx: number, cz: number, r: number): void {
  const dx = s.x - cx
  const dz = s.z - cz
  const d2 = dx * dx + dz * dz
  if (d2 >= r * r || d2 < 1e-8) return
  const d = Math.sqrt(d2)
  const nx = dx / d
  const nz = dz / d
  s.x = cx + nx * r
  s.z = cz + nz * r
  const vn = s.vx * nx + s.vz * nz
  if (vn < 0) {
    s.vx -= vn * nx
    s.vz -= vn * nz
  }
}

export function collideForest(s: Walker, radius = 0.45): void {
  // no forest and no boulders anywhere near the garden
  if (LS.cz - s.z < 400) return
  if (trees.size > 4000) trees.clear()
  if (rocks.size > 4000) rocks.clear()
  const tx = Math.floor(s.x / TREE_CELL)
  const tz = Math.floor(s.z / TREE_CELL)
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const k = key(tx + i, tz + j)
      let l = trees.get(k)
      if (!l) {
        l = []
        treesInCell(tx + i, tz + j, l)
        trees.set(k, l)
      }
      for (const t of l) push(s, t.x, t.z, radius + 0.028 * t.h)
    }
  }
  const rx = Math.floor(s.x / ROCK_CELL)
  const rz = Math.floor(s.z / ROCK_CELL)
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const k = key(rx + i, rz + j)
      let l = rocks.get(k)
      if (!l) {
        l = []
        rocksInCell(rx + i, rz + j, l)
        rocks.set(k, l)
      }
      for (const r of l) if (r.s >= 1.2) push(s, r.x, r.z, radius + 0.75 * r.s)
    }
  }
  // Eldervale: cottages and the well
  collideVillage(s, radius)
}

import { WORLD } from '../../config/world'

/**
 * Chunk & cell math shared by the scatter worker, the vegetation streamer and tests.
 *
 * A chunk is WORLD.chunkSize (32 m) square, indexed by integer (cx, cz) with its
 * minimum corner at (cx·32, cz·32). Each chunk is split into 4×4 cells of 8 m stored
 * in Morton (Z) order, so any aligned 2×2 block of cells is a contiguous range.
 */
export const CHUNK_SIZE: number = WORLD.chunkSize
export const CELLS_PER_SIDE = 4
export const CELL_COUNT = CELLS_PER_SIDE * CELLS_PER_SIDE
export const CELL_SIZE = CHUNK_SIZE / CELLS_PER_SIDE

/** Integer chunk coordinate containing world coordinate v. */
export function chunkCoord(v: number): number {
  return Math.floor(v / CHUNK_SIZE)
}

/** Unique integer key for a chunk (|cx|, |cz| < 32768). */
export function chunkKey(cx: number, cz: number): number {
  return (cx + 32768) * 65536 + (cz + 32768)
}

export function chunkFromKey(key: number): [number, number] {
  return [Math.floor(key / 65536) - 32768, (key % 65536) - 32768]
}

/** Morton index of cell (ix, iz) inside a chunk, both in [0, 4). */
export function mortonCell(ix: number, iz: number): number {
  return (ix & 1) | ((iz & 1) << 1) | ((ix & 2) << 1) | ((iz & 2) << 2)
}

/** Inverse of mortonCell: cell index → [ix, iz]. */
export const CELL_XZ: ReadonlyArray<readonly [number, number]> = (() => {
  const out: [number, number][] = new Array(CELL_COUNT)
  for (let iz = 0; iz < CELLS_PER_SIDE; iz++)
    for (let ix = 0; ix < CELLS_PER_SIDE; ix++) out[mortonCell(ix, iz)] = [ix, iz]
  return out
})()

/** Morton cell index of a point given in chunk-local coordinates (0 … 32). */
export function cellOfLocal(lx: number, lz: number): number {
  const ix = Math.min(CELLS_PER_SIDE - 1, Math.max(0, Math.floor(lx / CELL_SIZE)))
  const iz = Math.min(CELLS_PER_SIDE - 1, Math.max(0, Math.floor(lz / CELL_SIZE)))
  return mortonCell(ix, iz)
}

/** Shortest horizontal distance from (px, pz) to the rectangle [x0, x1] × [z0, z1]. */
export function rectMinDistance(px: number, pz: number, x0: number, z0: number, x1: number, z1: number): number {
  const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0
  const dz = pz < z0 ? z0 - pz : pz > z1 ? pz - z1 : 0
  return Math.sqrt(dx * dx + dz * dz)
}

/** Largest horizontal distance from (px, pz) to the rectangle [x0, x1] × [z0, z1]. */
export function rectMaxDistance(px: number, pz: number, x0: number, z0: number, x1: number, z1: number): number {
  const dx = Math.max(Math.abs(px - x0), Math.abs(px - x1))
  const dz = Math.max(Math.abs(pz - z0), Math.abs(pz - z1))
  return Math.sqrt(dx * dx + dz * dz)
}

/**
 * Chunks whose square lies (at least partly) within `radius` of (px, pz), sorted by
 * distance (nearest first). Returns chunk keys.
 */
export function chunksWithin(px: number, pz: number, radius: number, out: number[] = []): number[] {
  out.length = 0
  const c0x = chunkCoord(px - radius)
  const c1x = chunkCoord(px + radius)
  const c0z = chunkCoord(pz - radius)
  const c1z = chunkCoord(pz + radius)
  const tmp: { k: number; d: number }[] = []
  for (let cz = c0z; cz <= c1z; cz++) {
    for (let cx = c0x; cx <= c1x; cx++) {
      const x0 = cx * CHUNK_SIZE
      const z0 = cz * CHUNK_SIZE
      const d = rectMinDistance(px, pz, x0, z0, x0 + CHUNK_SIZE, z0 + CHUNK_SIZE)
      if (d <= radius) tmp.push({ k: chunkKey(cx, cz), d })
    }
  }
  tmp.sort((a, b) => a.d - b.d)
  for (const t of tmp) out.push(t.k)
  return out
}

/**
 * Distance thinning used by the far vegetation layers: an instance with rank r ∈ [0, 1)
 * survives up to distance `rankFadeDistance(r)`. Rank 0 lives to `far`, rank 1 fades at
 * `near`; `gamma` shapes how quickly the population thins (GLSL twin in the materials).
 */
export function rankFadeDistance(rank: number, near: number, far: number, gamma: number): number {
  return far - (far - near) * Math.pow(rank, gamma)
}

/** Largest rank (exclusive) still alive at distance d (inverse of rankFadeDistance). */
export function rankAliveAt(d: number, near: number, far: number, gamma: number): number {
  if (d <= near) return 1
  if (d >= far) return 0
  return Math.pow((far - d) / (far - near), 1 / gamma)
}

import { RIVER, SHELVES, SHELF_LEVEL } from '../terrain/landscape'

/**
 * Phase 7B — the Celestial Highlands: the trail, Eldervale and the bridge (shared by the
 * meshes, the terrain shader, vegetation clearings and walking collision).
 */

/** the trail from the garden's northern outskirts to the high viewpoint (x, z) */
export const TRAIL: readonly (readonly [number, number])[] = [
  [1010, -900],
  [1045, -1010],
  [1040, -1150],
  [913, -1243], // the Eldervale bridge
  [830, -1300],
  [845, -1420],
  [900, -1520], // Eldervale square
  [820, -1640],
  [720, -1740],
  [640, -1860], // Skyglass Meadow
  [560, -1990],
  [470, -2120], // the high viewpoint
]
export const TRAIL_HALF_WIDTH = 1.6

export const BRIDGE = { x: 913, z: -1243, ax: -0.814, az: -0.581, len: 30, half: 1.5 }

export interface Cottage {
  x: number
  z: number
  yaw: number
  /** 0 large two-storey home, 1 woodland cottage, 2 stone cottage with shed */
  kind: 0 | 1 | 2
  /** footprint half-extents (along the cottage's local x / z) */
  hx: number
  hz: number
}
export const ELDERVALE = { x: SHELVES[0]![0], z: SHELVES[0]![1], level: () => SHELF_LEVEL[0]! }
export const COTTAGES: readonly Cottage[] = [
  { x: 868, z: -1492, yaw: 0.35, kind: 0, hx: 5.2, hz: 4.2 },
  { x: 938, z: -1562, yaw: -0.62, kind: 1, hx: 3.8, hz: 3.2 },
  { x: 858, z: -1572, yaw: 1.18, kind: 2, hx: 4.4, hz: 3.4 },
]
export const WELL = { x: 904, z: -1526 }

export function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const abx = bx - ax
  const abz = bz - az
  const t = Math.min(1, Math.max(0, ((px - ax) * abx + (pz - az) * abz) / (abx * abx + abz * abz)))
  return Math.hypot(px - ax - abx * t, pz - az - abz * t)
}

export function trailDistance(x: number, z: number): number {
  let d = 1e9
  for (let i = 0; i < TRAIL.length - 1; i++) d = Math.min(d, segDist(x, z, TRAIL[i]![0], TRAIL[i]![1], TRAIL[i + 1]![0], TRAIL[i + 1]![1]))
  return d
}

export function riverDistance(x: number, z: number): number {
  let d = 1e9
  for (let i = 0; i < RIVER.length - 1; i++) d = Math.min(d, segDist(x, z, RIVER[i]!.x, RIVER[i]!.z, RIVER[i + 1]!.x, RIVER[i + 1]!.z) - RIVER[i]!.w)
  return d
}

/** 0 inside clearings (village, meadows, trail, river), 1 in the open forest */
export function clearingFactor(x: number, z: number): number {
  let k = 1
  for (const s of SHELVES) {
    const d = Math.hypot(x - s[0], z - s[1])
    k *= Math.min(1, Math.max(0, (d - s[2] * 0.9) / 40))
  }
  k *= Math.min(1, Math.max(0, (trailDistance(x, z) - 3) / 6))
  k *= Math.min(1, Math.max(0, (riverDistance(x, z) - 4) / 14))
  return k
}

/** GLSL: trail distance (needs nothing) */
export const TRAIL_GLSL = /* glsl */ `
float egTrailSeg(vec2 p, vec2 a, vec2 b) {
  vec2 ab = b - a;
  float t = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
  return length(p - a - ab * t);
}
float egTrailDistance(vec2 p) {
  float d = 1e9;
  ${TRAIL.slice(0, -1)
    .map((a, i) => `d = min(d, egTrailSeg(p, vec2(${a[0].toFixed(1)}, ${a[1].toFixed(1)}), vec2(${TRAIL[i + 1]![0].toFixed(1)}, ${TRAIL[i + 1]![1].toFixed(1)})));`)
    .join('\n  ')}
  return d;
}
`

/** walking collision with the cottages (oriented footprints) and the well */
export function collideVillage(s: { x: number; z: number; vx: number; vz: number }, radius = 0.45): void {
  if (Math.abs(s.x - ELDERVALE.x) > 140 || Math.abs(s.z - ELDERVALE.z) > 140) return
  for (const c of COTTAGES) {
    const cs = Math.cos(c.yaw)
    const sn = Math.sin(c.yaw)
    const dx = s.x - c.x
    const dz = s.z - c.z
    const lx = cs * dx - sn * dz
    const lz = sn * dx + cs * dz
    const ex = c.hx + radius
    const ez = c.hz + radius
    if (Math.abs(lx) >= ex || Math.abs(lz) >= ez) continue
    // push out along the shallower axis
    let nx = 0
    let nz = 0
    if (ex - Math.abs(lx) < ez - Math.abs(lz)) {
      const px = Math.sign(lx) * ex
      nx = px - lx
    } else {
      const pz = Math.sign(lz) * ez
      nz = pz - lz
    }
    // back to world (inverse rotation)
    const wx = cs * nx + sn * nz
    const wz = -sn * nx + cs * nz
    s.x += wx
    s.z += wz
    const l = Math.hypot(wx, wz) || 1
    const vn = (s.vx * wx + s.vz * wz) / l
    if (vn < 0) {
      s.vx -= (vn * wx) / l
      s.vz -= (vn * wz) / l
    }
  }
  const dw = Math.hypot(s.x - WELL.x, s.z - WELL.z)
  const rw = 1.3 + radius
  if (dw < rw && dw > 1e-6) {
    s.x = WELL.x + ((s.x - WELL.x) / dw) * rw
    s.z = WELL.z + ((s.z - WELL.z) / dw) * rw
  }
}

/** CPU walking height of the bridge deck (or -Infinity off the bridge) */
let deckY = Number.NaN
export function setBridgeDeck(y: number): void {
  deckY = y
}
export function bridgeDeckAt(x: number, z: number): number {
  if (Number.isNaN(deckY)) return -Infinity
  const dx = x - BRIDGE.x
  const dz = z - BRIDGE.z
  const u = dx * BRIDGE.ax + dz * BRIDGE.az
  const v = -dx * BRIDGE.az + dz * BRIDGE.ax
  if (Math.abs(u) > BRIDGE.len / 2 || Math.abs(v) > BRIDGE.half) return -Infinity
  return deckY + 0.35 * (1 - (2 * u / BRIDGE.len) ** 2)
}

import { TREE, TREE_OPEN } from '../tree/treeLayout'

/**
 * The Chapel of Eternal Silence: one permanent landmark at a fixed world position, 380 m
 * from the Tree of Eternity (off the spawn → tree line, clear of the roots and the pond).
 *
 * Chapel-local frame (metres): u runs from the entrance (u = -24, facing the tree) to the
 * altar (u = +22), v across the nave, y up from the floor (CHAPEL_FLOOR, heightField.ts).
 *   world.x = CHAPEL.x + u * ax + v * px        world.z = CHAPEL.z + u * az + v * pz
 * A Group with rotation.y = CHAPEL.rotY maps local (x = u, z = v) onto that frame.
 */
const ANG = TREE_OPEN.angle - 0.95
const DIST = 380

export const CHAPEL = {
  x: TREE.x + Math.cos(ANG) * DIST,
  z: TREE.z + Math.sin(ANG) * DIST,
  /** +u: entrance → altar (pointing away from the tree) */
  ax: Math.cos(ANG),
  az: Math.sin(ANG),
  /** +v */
  px: -Math.sin(ANG),
  pz: Math.cos(ANG),
  rotY: -ANG,
  distanceToTree: DIST,
}

/** main dimensions (chapel-local) */
export const CH = {
  front: -24,
  back: 22,
  halfW: 10,
  wallT: 1.2,
  /** inner faces */
  inFront: -22.8,
  inBack: 20.8,
  inHalfW: 8.8,
  wallH: 18,
  ridge: 31,
  vaultBase: 16,
  vaultTop: 25,
  doorHalf: 2.4,
  doorH: 7.4,
  /** side doorway from the nave into the bell tower room */
  towerDoor: [-21.6, -19.0] as [number, number],
  tower: { u0: -24, u1: -16, v0: 10, v1: 18 },
  /** flattened building pad (eases back into the meadow over 7 m) */
  pad: { u0: -27, u1: 23.5, v0: -12.5, v1: 19.5 },
  /** altar platform (three steps) */
  altar: { u0: 13.2, v: 7.2 },
  pillarsU: [-18, -12, -6, 0, 6, 12],
  pillarV: 5.6,
  windowsU: [-16, -8, 0, 8, 16],
  benchesU: [-20.5, -17.75, -15, -12.25, -9.5, -6.75, -4, -1.25, 1.5, 4.25, 7],
  benchV: [1.6, 5.0] as [number, number],
  piano: { u: 12.3, v: -7.3 },
  rope: { u: -20, v: 14 },
  /** the path toward the tree starts at the steps and ends near the roots */
  path: { start: -27, length: 178, amp: 9, wave: 95, halfWidth: 1.7 },
}

export function chapelToWorld(u: number, v: number): { x: number; z: number } {
  return { x: CHAPEL.x + u * CHAPEL.ax + v * CHAPEL.px, z: CHAPEL.z + u * CHAPEL.az + v * CHAPEL.pz }
}

export function worldToChapel(x: number, z: number): { u: number; v: number } {
  const dx = x - CHAPEL.x
  const dz = z - CHAPEL.z
  return { u: dx * CHAPEL.ax + dz * CHAPEL.az, v: dx * CHAPEL.px + dz * CHAPEL.pz }
}

/** signed distance (m) from local (u, v) to the building pad rectangle */
export function chapelPadDistance(u: number, v: number): number {
  const p = CH.pad
  const cu = (p.u0 + p.u1) * 0.5
  const cv = (p.v0 + p.v1) * 0.5
  const qx = Math.abs(u - cu) - (p.u1 - p.u0) * 0.5
  const qy = Math.abs(v - cv) - (p.v1 - p.v0) * 0.5
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0)
}

/** lateral offset (local v) of the winding path at distance s along it */
export function chapelPathOffset(s: number): number {
  const P = CH.path
  const ramp = Math.min(1, Math.max(0, s / 22))
  return P.amp * Math.sin((s * Math.PI * 2) / P.wave) * ramp * ramp * (3 - 2 * ramp)
}

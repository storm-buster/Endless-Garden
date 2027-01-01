import { CHAPEL_FLOOR } from '../terrain/heightField'
import { CH, CHAPEL, worldToChapel } from './chapelLayout'

/**
 * Lightweight chapel collision: boxes and circles in chapel-local (u, v), the doors' box
 * only while closed. Push-out along the shortest axis (no per-triangle tests).
 */
export const chapelState = {
  /** 0 closed .. 1 open (the doors pass at > 0.6) */
  doorOpen: 0,
}

type Box = [u0: number, u1: number, v0: number, v1: number]

const BOXES: Box[] = []
const CIRCLES: [u: number, v: number, r: number][] = []
{
  const t = CH.wallT
  BOXES.push([CH.front, CH.back, -CH.halfW, -CH.inHalfW]) // left wall
  BOXES.push([CH.front, CH.towerDoor[0], CH.inHalfW, CH.halfW]) // right wall, both sides of the tower doorway
  BOXES.push([CH.towerDoor[1], CH.back, CH.inHalfW, CH.halfW])
  BOXES.push([CH.inBack, CH.back, -CH.halfW, CH.halfW]) // back wall
  BOXES.push([CH.front, CH.front + t, -CH.halfW, -CH.doorHalf]) // front wall beside the doors
  BOXES.push([CH.front, CH.front + t, CH.doorHalf, CH.halfW])
  const T = CH.tower
  BOXES.push([T.u0, T.u0 + 1, T.v0, T.v1], [T.u1 - 1, T.u1, T.v0, T.v1], [T.u0, T.u1, T.v1 - 1, T.v1])
  for (const u of [-20, -12, -4, 4, 12, 20]) {
    BOXES.push([u - 0.8, u + 0.8, -CH.halfW - 2.4, -CH.halfW])
    if (u > -16) BOXES.push([u - 0.8, u + 0.8, CH.halfW, CH.halfW + 2.4])
  }
  for (const u of CH.benchesU) {
    BOXES.push([u - 0.4, u + 0.4, CH.benchV[0], CH.benchV[1]], [u - 0.4, u + 0.4, -CH.benchV[1], -CH.benchV[0]])
  }
  BOXES.push([17.9, 19.1, -1.6, 1.6]) // altar table
  BOXES.push([CH.piano.u - 1.3, CH.piano.u + 1.3, CH.piano.v - 0.9, CH.piano.v + 0.9]) // piano
  for (const u of CH.pillarsU) CIRCLES.push([u, CH.pillarV, 0.65], [u, -CH.pillarV, 0.65])
  CIRCLES.push([-27.5, 5.5, 1.2], [-27.5, -5.5, 1.2]) // guardian plinths
  // flying-buttress piers, porch piers, turrets
  for (const u of [-12, -4, 4, 12]) {
    BOXES.push([u - 1.1, u + 1.1, CH.halfW + 3.85, CH.halfW + 6.15], [u - 1.1, u + 1.1, -CH.halfW - 6.15, -CH.halfW - 3.85])
  }
  BOXES.push([CH.front - 2.9, CH.front, 3.8, 5.4], [CH.front - 2.9, CH.front, -5.4, -3.8])
  CIRCLES.push([CH.front - 0.4, -CH.halfW - 0.4, 2.2], [CH.back + 0.4, -CH.halfW - 0.4, 2.2], [CH.back + 0.4, CH.halfW + 0.4, 2.2])
}
const DOOR_BOX: Box = [CH.front + 0.1, CH.front + 1.1, -CH.doorHalf, CH.doorHalf]

function pushBox(l: { u: number; v: number }, b: Box, r: number): boolean {
  const u0 = b[0] - r
  const u1 = b[1] + r
  const v0 = b[2] - r
  const v1 = b[3] + r
  if (l.u <= u0 || l.u >= u1 || l.v <= v0 || l.v >= v1) return false
  const du0 = l.u - u0
  const du1 = u1 - l.u
  const dv0 = l.v - v0
  const dv1 = v1 - l.v
  const m = Math.min(du0, du1, dv0, dv1)
  if (m === du0) l.u = u0
  else if (m === du1) l.u = u1
  else if (m === dv0) l.v = v0
  else l.v = v1
  return true
}

/** keeps a walker (player body / first-person eye) out of the chapel's solid parts */
export function collideChapel(s: { x: number; z: number; vx: number; vz: number }, radius = 0.45): void {
  const dx = s.x - CHAPEL.x
  const dz = s.z - CHAPEL.z
  if (dx * dx + dz * dz > 60 * 60) return
  const l = worldToChapel(s.x, s.z)
  const u0 = l.u
  const v0 = l.v
  for (let pass = 0; pass < 2; pass++) {
    for (const b of BOXES) pushBox(l, b, radius)
    if (chapelState.doorOpen < 0.6) pushBox(l, DOOR_BOX, radius)
    for (const c of CIRCLES) {
      const cu = l.u - c[0]
      const cv = l.v - c[1]
      const lim = c[2] + radius
      const d = Math.hypot(cu, cv)
      if (d < lim && d > 1e-4) {
        l.u = c[0] + (cu / d) * lim
        l.v = c[1] + (cv / d) * lim
      }
    }
  }
  const du = l.u - u0
  const dv = l.v - v0
  if (du === 0 && dv === 0) return
  // back to world: shift and cancel the velocity into the obstacle
  const wx = du * CHAPEL.ax + dv * CHAPEL.px
  const wz = du * CHAPEL.az + dv * CHAPEL.pz
  s.x += wx
  s.z += wz
  const len = Math.hypot(wx, wz)
  if (len > 1e-6) {
    const nx = wx / len
    const nz = wz / len
    const vn = s.vx * nx + s.vz * nz
    if (vn < 0) {
      s.vx -= vn * nx
      s.vz -= vn * nz
    }
  }
}

/** true when (x, z) lies inside the nave */
export function insideChapel(x: number, z: number): boolean {
  const l = worldToChapel(x, z)
  return l.u > CH.inFront && l.u < CH.inBack && Math.abs(l.v) < CH.inHalfW
}

/** third-person camera: stays inside while the player is inside, outside the walls otherwise */
export function pushCameraForChapel(c: { x: number; y: number; z: number }, playerX: number, playerZ: number): void {
  const dx = c.x - CHAPEL.x
  const dz = c.z - CHAPEL.z
  if (dx * dx + dz * dz > 70 * 70) return
  const l = worldToChapel(c.x, c.z)
  const y = c.y - CHAPEL_FLOOR
  let u = l.u
  let v = l.v
  if (insideChapel(playerX, playerZ)) {
    u = Math.min(CH.inBack - 0.4, Math.max(CH.inFront + 0.4, u))
    v = Math.min(CH.inHalfW - 0.4, Math.max(-CH.inHalfW + 0.4, v))
    c.y = Math.min(c.y, CHAPEL_FLOOR + 21)
  } else if (y < CH.ridge && u > CH.front - 0.3 && u < CH.back + 0.3 && Math.abs(v) < CH.halfW + 0.3) {
    const du0 = u - (CH.front - 0.3)
    const du1 = CH.back + 0.3 - u
    const dv = CH.halfW + 0.3 - Math.abs(v)
    const m = Math.min(du0, du1, dv)
    if (m === du0) u = CH.front - 0.3
    else if (m === du1) u = CH.back + 0.3
    else v = Math.sign(v || 1) * (CH.halfW + 0.3)
  } else return
  c.x = CHAPEL.x + u * CHAPEL.ax + v * CHAPEL.px
  c.z = CHAPEL.z + u * CHAPEL.az + v * CHAPEL.pz
}

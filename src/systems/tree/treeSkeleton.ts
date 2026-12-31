import { Vector3 } from 'three'
import { TREE_SITE, terrainHeight } from '../terrain/heightField'
import { TREE, TREE_HOLLOW, TREE_OPEN, smooth01, treeRandom } from './treeLayout'

/**
 * Deterministic skeleton of the Tree of Eternity (pure data, generated once): the twisted
 * trunk strands and core, the main limbs, secondary branches, twigs, the roots, blossom and
 * vine anchors, and the lightweight collision volumes. Tree-local coordinates.
 */
export interface TreeBranch {
  pts: Vector3[]
  radii: number[]
  /** corruption order per point: the front passes once the corruption progress exceeds it */
  order: number[]
  /** distance (m) the heartbeat energy travels from the heart to each point */
  flow: number[]
  /** 0 trunk, 1 limb / branch, 2 twig, 3 root */
  kind: number
  seed: number
  segs: number
}

export interface TreeSkeleton {
  wood: TreeBranch[]
  twigs: TreeBranch[]
  /** blossom anchors: local position + height in the canopy 0..1 */
  anchors: { p: Vector3; h: number }[]
  /** vine anchors: local position + hanging length (m) */
  vines: { p: Vector3; length: number }[]
  /** solid parts of the roots: world xz + radius */
  rootCircles: { x: number; z: number; r: number }[]
}

/** Trunk radius at height h above the base (root flare at the ground, slim at the fork). */
export function trunkRadiusAt(h: number): number {
  const k = Math.min(1, Math.max(0, h / TREE.forkHeight))
  return 9 + 17 * Math.pow(1 - k, 1.6) + 8 * Math.exp(-Math.max(h, 0) / 14)
}

function angleGap(a: number, b: number): number {
  let d = Math.abs(a - b) % (Math.PI * 2)
  if (d > Math.PI) d = Math.PI * 2 - d
  return d
}

/** 0..1: how deep a trunk point lies inside the hollow opening (arched top). */
export function hollowMask(x: number, y: number, z: number): number {
  const d = angleGap(Math.atan2(z, x), TREE_OPEN.angle)
  const ang = 1 - smooth01(TREE_HOLLOW.halfAngle * 0.6, TREE_HOLLOW.halfAngle, d)
  if (ang <= 0) return 0
  const top = TREE_HOLLOW.height * (1 - 0.45 * Math.min(1, d / TREE_HOLLOW.halfAngle) ** 2)
  return ang * (1 - smooth01(top * 0.72, top, y))
}

function groundRel(x: number, z: number): number {
  return terrainHeight(TREE.x + x, TREE.z + z) - TREE_SITE.ground
}

function branchOrder(y: number): number {
  return 0.55 + 0.2 * Math.min(1, Math.max(0, (y - TREE.forkHeight) / (TREE.height - TREE.forkHeight)))
}

interface Grown {
  pts: Vector3[]
  radii: number[]
  az: number[]
  pitch: number[]
}

/** A curving limb: pitch eases from pitch0 to pitch1, the heading wanders a little. */
function grow(rnd: () => number, start: Vector3, az0: number, pitch0: number, pitch1: number, length: number, r0: number, r1: number, steps: number): Grown {
  const out: Grown = { pts: [start.clone()], radii: [r0], az: [az0], pitch: [pitch0] }
  let az = az0
  const p = start.clone()
  const step = length / steps
  const curl = (rnd() - 0.5) * 0.08
  for (let k = 1; k <= steps; k++) {
    const t = k / steps
    const pitch = pitch0 + (pitch1 - pitch0) * Math.pow(t, 0.8) - 0.25 * t * t * t
    az += curl + (rnd() - 0.5) * 0.1
    const c = Math.cos(pitch)
    p.x += Math.cos(az) * c * step
    p.y += Math.sin(pitch) * step
    p.z += Math.sin(az) * c * step
    out.pts.push(p.clone())
    out.radii.push(r0 + (r1 - r0) * Math.pow(t, 0.85))
    out.az.push(az)
    out.pitch.push(pitch)
  }
  return out
}

function toBranch(g: Grown, kind: number, flow0: number, seed: number, segs: number): TreeBranch {
  const flow: number[] = []
  const order: number[] = []
  let acc = flow0
  for (let i = 0; i < g.pts.length; i++) {
    if (i > 0) acc += g.pts[i].distanceTo(g.pts[i - 1])
    flow.push(acc)
    order.push(branchOrder(g.pts[i].y))
  }
  return { pts: g.pts, radii: g.radii, order, flow, kind, seed, segs }
}

let cached: TreeSkeleton | null = null

export function getTreeSkeleton(): TreeSkeleton {
  if (!cached) cached = buildSkeleton()
  return cached
}

function buildSkeleton(): TreeSkeleton {
  const rnd = treeRandom(TREE.seed)
  const F = TREE.forkHeight
  const wood: TreeBranch[] = []
  const twigs: TreeBranch[] = []
  const anchors: TreeSkeleton['anchors'] = []
  const vines: TreeSkeleton['vines'] = []
  const limbs: Grown[] = []
  const limbFlow: number[] = []

  // ---- trunk: six strands twisting round each other, a rough core filling the gaps
  const STRANDS = 6
  for (let i = 0; i < STRANDS; i++) {
    const phase = (i / STRANDS) * Math.PI * 2 + rnd() * 0.35
    const twist = Math.PI * (1.05 + rnd() * 0.25)
    const wob = rnd() * 10
    const b: TreeBranch = { pts: [], radii: [], order: [], flow: [], kind: 0, seed: rnd(), segs: 16 }
    const RINGS = 30
    let a = phase
    for (let k = 0; k <= RINGS; k++) {
      const t = k / RINGS
      const h = -4 + t * (F + 10)
      const R = trunkRadiusAt(h)
      a = phase + twist * t
      const off = R * 0.52 + Math.sin(h * 0.045 + wob) * 1.2
      b.pts.push(new Vector3(Math.cos(a) * off, h, Math.sin(a) * off))
      b.radii.push(R * (0.5 + 0.04 * Math.sin(h * 0.06 + wob)))
      b.order.push(0.34 + 0.24 * Math.min(1, Math.max(0, h / F)))
      b.flow.push(Math.abs(h - TREE.heartHeight))
    }
    wood.push(b)
    // each strand parts from the others as a main limb
    const top = b.pts[b.pts.length - 1]
    const g = grow(rnd, top, a + (rnd() - 0.5) * 0.3, 0.98 + rnd() * 0.12, 0.12 + rnd() * 0.15, 150 + rnd() * 35, b.radii[b.radii.length - 1] * 0.95, 0.7, 18)
    limbs.push(g)
    limbFlow.push(F - TREE.heartHeight)
  }
  {
    const b: TreeBranch = { pts: [], radii: [], order: [], flow: [], kind: 0, seed: rnd(), segs: 20 }
    for (let k = 0; k <= 26; k++) {
      const h = -4 + (k / 26) * (F + 22)
      b.pts.push(new Vector3(Math.sin(h * 0.02) * 1.5, h, Math.cos(h * 0.017) * 1.5))
      b.radii.push(trunkRadiusAt(h) * 0.74)
      b.order.push(0.34 + 0.24 * Math.min(1, Math.max(0, h / F)))
      b.flow.push(Math.abs(h - TREE.heartHeight))
    }
    wood.push(b)
  }
  // the crown: three limbs rising from the core toward the top
  for (let i = 0; i < 3; i++) {
    const az = (i / 3) * Math.PI * 2 + rnd()
    const g = grow(rnd, new Vector3(Math.cos(az) * 3, F + 14, Math.sin(az) * 3), az, 1.32 + rnd() * 0.1, 0.55 + rnd() * 0.2, 195 + rnd() * 25, 5.2, 0.8, 18)
    limbs.push(g)
    limbFlow.push(F + 14 - TREE.heartHeight)
  }

  // ---- limbs, secondary branches, twigs; blossom and vine anchors
  const secondaries: { g: Grown; flow0: number }[] = []
  for (let li = 0; li < limbs.length; li++) {
    const L = limbs[li]
    wood.push(toBranch(L, 1, limbFlow[li], rnd(), 11))
    const n = L.pts.length - 1
    for (let s = 0; s < 5; s++) {
      const ta = 0.25 + s * 0.15 + (rnd() - 0.5) * 0.06
      const k = Math.min(n - 1, Math.max(1, Math.round(ta * n)))
      const side = s % 2 === 0 ? 1 : -1
      const az = L.az[k] + side * (0.6 + rnd() * 0.65)
      const pitch0 = L.pitch[k] + (rnd() * 0.55 - 0.1)
      const g = grow(rnd, L.pts[k], az, pitch0, pitch0 - 0.35, (55 + rnd() * 35) * (1 - 0.35 * ta), L.radii[k] * 0.55, 0.22, 10)
      secondaries.push({ g, flow0: limbFlow[li] + ta * 170 })
    }
    // the limb tip carries blossoms too
    for (let k = n - 3; k <= n; k++) anchors.push({ p: L.pts[k].clone(), h: 1 })
  }
  for (const { g, flow0 } of secondaries) {
    wood.push(toBranch(g, 1, flow0, rnd(), 7))
    const n = g.pts.length - 1
    for (let s = 0; s < 3; s++) {
      const ta = 0.35 + s * 0.28 + (rnd() - 0.5) * 0.08
      const k = Math.min(n - 1, Math.max(1, Math.round(ta * n)))
      const az = g.az[k] + (s % 2 === 0 ? 1 : -1) * (0.5 + rnd() * 0.7)
      const pitch0 = 0.25 + rnd() * 0.6
      const tw = grow(rnd, g.pts[k], az, pitch0, pitch0 - 0.3, 14 + rnd() * 14, Math.max(0.15, g.radii[k] * 0.6), 0.09, 5)
      twigs.push(toBranch(tw, 2, flow0 + ta * 70, rnd(), 5))
      for (const t of [0.35, 0.6, 0.85, 1]) {
        const p = tw.pts[Math.round(t * (tw.pts.length - 1))]
        anchors.push({ p: p.clone(), h: Math.min(1, Math.max(0, (p.y - (F - 20)) / (TREE.height - F + 20))) })
      }
    }
    anchors.push({ p: g.pts[n].clone(), h: Math.min(1, Math.max(0, (g.pts[n].y - (F - 20)) / (TREE.height - F + 20))) })
  }
  // vines hang from the branches; some reach almost to the ground
  for (let i = 0; i < 420; i++) {
    const src = secondaries[Math.floor(rnd() * secondaries.length)].g
    const k = Math.min(src.pts.length - 1, Math.max(1, Math.round((0.2 + rnd() * 0.75) * (src.pts.length - 1))))
    const p = src.pts[k].clone()
    p.y -= src.radii[k] * 0.6
    const room = p.y - groundRel(p.x, p.z)
    const length = rnd() < 0.14 ? Math.min(230, room - (6 + rnd() * 20)) : Math.min(room - 6, 10 + rnd() * 45)
    if (length > 4) vines.push({ p, length })
  }

  // ---- roots: radiating from the base, leaving the approach to the hollow open
  const rootCircles: TreeSkeleton['rootCircles'] = []
  const ROOTS = 13
  for (let i = 0; i < ROOTS; i++) {
    const a0 = TREE_OPEN.angle + 0.55 + ((i + 0.5) / ROOTS) * (Math.PI * 2 - 1.1) + (rnd() - 0.5) * 0.12
    const arch = i % 3 === 1
    const D = 105 + rnd() * 45
    const r0 = 8 + rnd() * 3
    const bend = (rnd() - 0.5) * 0.7
    const seed = rnd()
    const b: TreeBranch = { pts: [], radii: [], order: [], flow: [], kind: 3, seed, segs: 12 }
    const STEPS = 22
    const rAt = (t: number) => r0 * (1 - 0.86 * Math.pow(t, 0.9)) + 0.5
    const base = (t: number) => rAt(t) * (0.3 - 1.25 * smooth01(0.72, 1, t))
    const archAmt = arch ? rAt(0.43) + 3.8 + rnd() * 3 - base(0.43) : rAt(0.43) * 0.4 * rnd()
    let along = 0
    let prev: Vector3 | null = null
    for (let k = 0; k <= STEPS; k++) {
      const t = k / STEPS
      const dist = TREE.trunkRadius * 0.55 + t * D
      const a = a0 + bend * t + Math.sin(t * 5 + seed * 9) * 0.05
      const x = Math.cos(a) * dist
      const z = Math.sin(a) * dist
      const r = rAt(t)
      const yc = base(t) + archAmt * Math.sin(Math.PI * Math.min(1, Math.max(0, (t - 0.08) / 0.7)))
      const g = groundRel(x, z)
      const p = new Vector3(x, g + yc, z)
      if (prev) along += p.distanceTo(prev)
      prev = p
      b.pts.push(p)
      b.radii.push(r)
      b.order.push(0.16 + 0.16 * (1 - t))
      b.flow.push(TREE.heartHeight + along)
      // solid where the player cannot pass under it: the widest section in the 0..1.8 m band
      const hb = Math.min(1.8, Math.max(0, yc))
      const w = Math.sqrt(Math.max(r * r - (yc - hb) * (yc - hb), 0))
      if (w > 0.6 && yc - r < 2.2) rootCircles.push({ x: TREE.x + x, z: TREE.z + z, r: w * 0.92 })
    }
    wood.push(b)
  }
  return { wood, twigs, anchors, vines, rootCircles }
}

// ---- collision ------------------------------------------------------------------------

/** keeps a walker (player body / first-person eye) outside the trunk and the solid roots */
export function collideTree(s: { x: number; z: number; vx: number; vz: number }, radius = 0.45): void {
  const dx = s.x - TREE.x
  const dz = s.z - TREE.z
  const d2 = dx * dx + dz * dz
  if (d2 > 175 * 175) return
  const sk = getTreeSkeleton()
  for (let pass = 0; pass < 2; pass++) {
    // trunk (the hollow opening lets the player step inside, under the heart)
    const tx = s.x - TREE.x
    const tz = s.z - TREE.z
    const d = Math.hypot(tx, tz)
    const inHollow = angleGap(Math.atan2(tz, tx), TREE_OPEN.angle) < TREE_HOLLOW.halfAngle * 0.8
    const limit = (inHollow ? 17 : 35) + radius
    if (d < limit) pushOut(s, tx, tz, d, limit)
    for (const c of sk.rootCircles) {
      const cx = s.x - c.x
      const cz = s.z - c.z
      const lim = c.r + radius
      if (Math.abs(cx) > lim || Math.abs(cz) > lim) continue
      const cd = Math.hypot(cx, cz)
      if (cd < lim) pushOut(s, cx, cz, cd, lim)
    }
  }
}

function pushOut(s: { x: number; z: number; vx: number; vz: number }, dx: number, dz: number, d: number, limit: number): void {
  let nx = TREE_OPEN.x
  let nz = TREE_OPEN.z
  if (d > 1e-4) {
    nx = dx / d
    nz = dz / d
  }
  const k = limit - d
  s.x += nx * k
  s.z += nz * k
  const vn = s.vx * nx + s.vz * nz
  if (vn < 0) {
    s.vx -= vn * nx
    s.vz -= vn * nz
  }
}

/** keeps the third-person camera out of the trunk (no clipping into the bark) */
export function pushCameraOutOfTree(c: { x: number; y: number; z: number }): void {
  const dx = c.x - TREE.x
  const dz = c.z - TREE.z
  const d2 = dx * dx + dz * dz
  if (d2 > 45 * 45) return
  const h = c.y - TREE_SITE.ground
  if (h > TREE.forkHeight || h < -5) return
  const d = Math.sqrt(d2)
  const inHollow = angleGap(Math.atan2(dz, dx), TREE_OPEN.angle) < TREE_HOLLOW.halfAngle * 0.8 && h < TREE_HOLLOW.height * 0.8
  const limit = inHollow ? 14 : trunkRadiusAt(h) * 1.06 + 0.8
  if (d >= limit) return
  const nx = d > 1e-4 ? dx / d : TREE_OPEN.x
  const nz = d > 1e-4 ? dz / d : TREE_OPEN.z
  c.x = TREE.x + nx * limit
  c.z = TREE.z + nz * limit
}

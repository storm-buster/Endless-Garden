import type { Bone } from 'three'
import { limbAt, torsoAt, type BodyProfile, type LimbName } from '../bodyProfile'
import type { BoneName, CharacterRig } from '../rig'

/**
 * Body collision capsules for the secondary motion (hair / cloth / accessories).
 *
 * Built once from the body volume contract (bodyProfile) and the rig's bind pose; every
 * capsule is attached to one body bone and follows its CURRENT world matrix (rest
 * rotations are identity, so bind offsets relative to the bone's bind position are the
 * bone-local offsets). Torso slices are horizontal (X axis) capsules whose stadium
 * cross-section approximates the elliptical torso ring; limbs are tapered capsules along
 * their bone segments; the head is a vertical capsule inside its ellipsoid.
 */
export interface BodyCapsules {
  count: number
  names: string[]
  bones: Bone[]
  /** endpoints relative to the bone's bind position (model axes): ax ay az bx by bz */
  local: Float64Array
  /** bind-pose model-space endpoints */
  bind: Float64Array
  /** radius at a / at b (m) */
  ra: Float64Array
  rb: Float64Array
  /** current world endpoints (after updateCapsules) and the previous frame's */
  cur: Float64Array
  prev: Float64Array
}

interface CapsuleDef {
  name: string
  bone: BoneName
  a: [number, number, number]
  b: [number, number, number]
  ra: number
  rb: number
}

function limbRadius(profile: BodyProfile, limb: LimbName, t: number, scale: number): number {
  const r = limbAt(profile, limb, t)
  return 0.5 * (r.rx + r.rz) * scale
}

function torsoSlice(profile: BodyProfile, name: string, bone: BoneName, y: number): CapsuleDef {
  const r = torsoAt(profile, y)
  const rad = 0.96 * (r.hz + 0.5 * (r.front + r.back))
  // torsoPoint: front extent = cz - hz - front, back extent = cz + hz + back
  const cz = r.cz + 0.5 * (r.back - r.front)
  const half = Math.max(0, r.hx * 0.98 - rad)
  return { name, bone, a: [-half, y, cz], b: [half, y, cz], ra: rad, rb: rad }
}

export function capsuleDefs(rig: CharacterRig, profile: BodyProfile): CapsuleDef[] {
  const R = rig.rest
  const v = (p: { x: number; y: number; z: number }): [number, number, number] => [p.x, p.y, p.z]
  const defs: CapsuleDef[] = [
    torsoSlice(profile, 'pelvis', 'hips', R.hips.y - 0.03),
    torsoSlice(profile, 'waist', 'spine', 0.5 * (R.spine.y + R.chest.y)),
    torsoSlice(profile, 'chest', 'chest', R.chest.y + 0.55 * (R.upperChest.y - R.chest.y)),
    torsoSlice(profile, 'shoulders', 'upperChest', R.upperChest.y + 0.045),
    { name: 'neck', bone: 'neck', a: v(R.neck), b: v(R.head), ra: limbRadius(profile, 'neck', 0, 0.95), rb: limbRadius(profile, 'neck', 1, 0.95) },
  ]
  const h = profile.head
  const hr = 0.97 * 0.5 * (h.radii[0] + h.radii[2])
  const hh = Math.max(0, h.radii[1] - hr) * 0.8
  defs.push({ name: 'head', bone: 'head', a: [h.center[0], h.center[1] - hh, h.center[2]], b: [h.center[0], h.center[1] + hh, h.center[2]], ra: hr, rb: hr })
  for (const s of ['L', 'R'] as const) {
    const up = `upperArm${s}` as BoneName
    const lo = `lowerArm${s}` as BoneName
    const ha = `hand${s}` as BoneName
    const ul = `upperLeg${s}` as BoneName
    const ll = `lowerLeg${s}` as BoneName
    const ft = `foot${s}` as BoneName
    defs.push({ name: up, bone: up, a: v(R[up]), b: v(R[lo]), ra: limbRadius(profile, 'upperArm', 0.15, 0.95), rb: limbRadius(profile, 'upperArm', 1, 0.95) })
    defs.push({ name: lo, bone: lo, a: v(R[lo]), b: v(R[ha]), ra: limbRadius(profile, 'lowerArm', 0.2, 0.95), rb: limbRadius(profile, 'lowerArm', 1, 0.95) })
    defs.push({ name: ul, bone: ul, a: v(R[ul]), b: v(R[ll]), ra: limbRadius(profile, 'upperLeg', 0.12, 0.97), rb: limbRadius(profile, 'upperLeg', 1, 0.97) })
    defs.push({ name: ll, bone: ll, a: v(R[ll]), b: v(R[ft]), ra: limbRadius(profile, 'lowerLeg', 0.3, 0.97), rb: limbRadius(profile, 'lowerLeg', 1, 0.97) })
  }
  return defs
}

export function buildBodyCapsules(rig: CharacterRig, profile: BodyProfile): BodyCapsules {
  const defs = capsuleDefs(rig, profile)
  const n = defs.length
  const caps: BodyCapsules = {
    count: n,
    names: defs.map((d) => d.name),
    bones: defs.map((d) => rig.bones[d.bone]),
    local: new Float64Array(n * 6),
    bind: new Float64Array(n * 6),
    ra: new Float64Array(n),
    rb: new Float64Array(n),
    cur: new Float64Array(n * 6),
    prev: new Float64Array(n * 6),
  }
  defs.forEach((d, i) => {
    const o = rig.rest[d.bone]
    caps.bind.set([d.a[0], d.a[1], d.a[2], d.b[0], d.b[1], d.b[2]], i * 6)
    caps.local.set([d.a[0] - o.x, d.a[1] - o.y, d.a[2] - o.z, d.b[0] - o.x, d.b[1] - o.y, d.b[2] - o.z], i * 6)
    caps.ra[i] = d.ra
    caps.rb[i] = d.rb
  })
  return caps
}

/** Current world endpoints from the bones' world matrices (allocation free). */
export function updateCapsules(caps: BodyCapsules): void {
  const L = caps.local
  const out = caps.cur
  for (let i = 0; i < caps.count; i++) {
    const e = caps.bones[i].matrixWorld.elements
    for (let k = 0; k < 2; k++) {
      const o = i * 6 + k * 3
      const x = L[o]
      const y = L[o + 1]
      const z = L[o + 2]
      out[o] = e[0] * x + e[4] * y + e[8] * z + e[12]
      out[o + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
      out[o + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
    }
  }
}

/**
 * Signed distance of point p to the capsule surface stored at `o` in `ends`
 * (negative = inside). Used by tests and the bind-pose precomputation.
 */
export function capsuleSurfaceDistance(ends: ArrayLike<number>, o: number, ra: number, rb: number, px: number, py: number, pz: number): number {
  const ax = ends[o]
  const ay = ends[o + 1]
  const az = ends[o + 2]
  const abx = ends[o + 3] - ax
  const aby = ends[o + 4] - ay
  const abz = ends[o + 5] - az
  const l2 = abx * abx + aby * aby + abz * abz
  let t = l2 > 1e-12 ? ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / l2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const dx = px - (ax + abx * t)
  const dy = py - (ay + aby * t)
  const dz = pz - (az + abz * t)
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - (ra + (rb - ra) * t)
}

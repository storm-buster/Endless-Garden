import { Bone, BufferAttribute, Group, Matrix4, Skeleton, SkinnedMesh, Vector3, type BufferGeometry, type Object3D } from 'three'
import type { Gender } from './characterState'

/**
 * Shared humanoid rig (both characters, both forms - one skeleton layout, so every
 * animation and transformation works on either body).
 *
 * MODEL SPACE: metres, Y up, feet on y = 0, the character FACES -Z, its RIGHT side is +X
 * (suffix R = +X, L = -X). Bind pose = relaxed A-pose (arms ~52 deg below horizontal,
 * palms toward the thighs, thumbs forward).
 *
 * BONE FRAMES: every bone's rest (bind) rotation is the IDENTITY in model space; rest
 * positions are pure translations. A bone's local rotation therefore rotates about the
 * model axes: +X rotation pitches a limb (its tail swings toward +Y/-Z.), Y twists,
 * Z rolls sideways. Animation sets `bone.quaternion` directly (identity = bind pose).
 *
 * Build order: parts call `addChain` while building (bone indices are final at once),
 * the assembler then calls `finalize()` (creates the Skeleton) and binds every
 * SkinnedMesh found in the parts to it. Parts never call `bind` themselves.
 */
export const BODY_BONES = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'jaw', 'eyeL', 'eyeR',
  'shoulderL', 'upperArmL', 'lowerArmL', 'handL',
  'thumb1L', 'thumb2L', 'index1L', 'index2L', 'middle1L', 'middle2L', 'ring1L', 'ring2L', 'pinky1L', 'pinky2L',
  'shoulderR', 'upperArmR', 'lowerArmR', 'handR',
  'thumb1R', 'thumb2R', 'index1R', 'index2R', 'middle1R', 'middle2R', 'ring1R', 'ring2R', 'pinky1R', 'pinky2R',
  'upperLegL', 'lowerLegL', 'footL', 'toesL',
  'upperLegR', 'lowerLegR', 'footR', 'toesR',
] as const
export type BoneName = (typeof BODY_BONES)[number]

const PARENT: Record<BoneName, BoneName | null> = {
  hips: null, spine: 'hips', chest: 'spine', upperChest: 'chest', neck: 'upperChest', head: 'neck', jaw: 'head', eyeL: 'head', eyeR: 'head',
  shoulderL: 'upperChest', upperArmL: 'shoulderL', lowerArmL: 'upperArmL', handL: 'lowerArmL',
  thumb1L: 'handL', thumb2L: 'thumb1L', index1L: 'handL', index2L: 'index1L', middle1L: 'handL', middle2L: 'middle1L', ring1L: 'handL', ring2L: 'ring1L', pinky1L: 'handL', pinky2L: 'pinky1L',
  shoulderR: 'upperChest', upperArmR: 'shoulderR', lowerArmR: 'upperArmR', handR: 'lowerArmR',
  thumb1R: 'handR', thumb2R: 'thumb1R', index1R: 'handR', index2R: 'index1R', middle1R: 'handR', middle2R: 'middle1R', ring1R: 'handR', ring2R: 'ring1R', pinky1R: 'handR', pinky2R: 'pinky1R',
  upperLegL: 'hips', lowerLegL: 'upperLegL', footL: 'lowerLegL', toesL: 'footL',
  upperLegR: 'hips', lowerLegR: 'upperLegR', footR: 'lowerLegR', toesR: 'footR',
}

/** The child whose head is this bone's tail (segment used for skinning / spread). */
export const BONE_TAIL: Partial<Record<BoneName, BoneName>> = {
  hips: 'spine', spine: 'chest', chest: 'upperChest', upperChest: 'neck', neck: 'head',
  shoulderL: 'upperArmL', upperArmL: 'lowerArmL', lowerArmL: 'handL',
  shoulderR: 'upperArmR', upperArmR: 'lowerArmR', lowerArmR: 'handR',
  upperLegL: 'lowerLegL', lowerLegL: 'footL', footL: 'toesL',
  upperLegR: 'lowerLegR', lowerLegR: 'footR', footR: 'toesR',
  thumb1L: 'thumb2L', index1L: 'index2L', middle1L: 'middle2L', ring1L: 'ring2L', pinky1L: 'pinky2L',
  thumb1R: 'thumb2R', index1R: 'index2R', middle1R: 'middle2R', ring1R: 'ring2R', pinky1R: 'pinky2R',
}

/** Arm direction in the bind pose (right arm; left = mirrored X). */
const ARM_DOWN = (52 * Math.PI) / 180
export const ARM_DIR_R = new Vector3(Math.cos(ARM_DOWN), -Math.sin(ARM_DOWN), 0)
/** right palm normal (toward the thigh) and thumb direction (forward) in the bind pose */
export const PALM_NORMAL_R = new Vector3(-Math.sin(ARM_DOWN), -Math.cos(ARM_DOWN), 0)
export const THUMB_DIR_R = new Vector3(0, 0, -1)

function malePositions(): Record<BoneName, Vector3> {
  const P = {} as Record<BoneName, Vector3>
  const v = (x: number, y: number, z: number) => new Vector3(x, y, z)
  P.hips = v(0, 0.98, 0)
  P.spine = v(0, 1.08, 0)
  P.chest = v(0, 1.22, -0.005)
  P.upperChest = v(0, 1.34, -0.005)
  P.neck = v(0, 1.48, 0.005)
  P.head = v(0, 1.575, -0.005)
  P.jaw = v(0, 1.618, -0.035)
  P.eyeR = v(0.031, 1.676, -0.074)
  P.shoulderR = v(0.025, 1.445, 0)
  P.upperArmR = v(0.175, 1.435, 0.01)
  P.lowerArmR = P.upperArmR.clone().addScaledVector(ARM_DIR_R, 0.285)
  P.handR = P.lowerArmR.clone().addScaledVector(ARM_DIR_R, 0.255)
  const a = ARM_DIR_R
  const n = PALM_NORMAL_R
  const t = THUMB_DIR_R
  const knuckle = (side: number, len: number) => P.handR.clone().addScaledVector(a, len).addScaledVector(t, side).addScaledVector(n, 0.004)
  P.thumb1R = P.handR.clone().addScaledVector(a, 0.025).addScaledVector(t, 0.022).addScaledVector(n, 0.014)
  P.thumb2R = P.thumb1R.clone().addScaledVector(a, 0.026).addScaledVector(t, 0.03).addScaledVector(n, 0.006)
  P.index1R = knuckle(0.028, 0.094)
  P.middle1R = knuckle(0.009, 0.097)
  P.ring1R = knuckle(-0.01, 0.093)
  P.pinky1R = knuckle(-0.027, 0.085)
  P.index2R = P.index1R.clone().addScaledVector(a, 0.042)
  P.middle2R = P.middle1R.clone().addScaledVector(a, 0.046)
  P.ring2R = P.ring1R.clone().addScaledVector(a, 0.043)
  P.pinky2R = P.pinky1R.clone().addScaledVector(a, 0.034)
  P.upperLegR = v(0.092, 0.93, 0)
  P.lowerLegR = v(0.098, 0.505, -0.008)
  P.footR = v(0.102, 0.085, 0.028)
  P.toesR = v(0.105, 0.022, -0.105)
  for (const name of BODY_BONES) {
    if (!name.endsWith('R')) continue
    const l = name.slice(0, -1) + 'L'
    if (l in PARENT) {
      const r = P[name as BoneName]
      P[l as BoneName] = new Vector3(-r.x, r.y, r.z)
    }
  }
  return P
}

/** Female proportions: 0.935 x height, narrower shoulders, slightly wider hips. */
function femalePositions(): Record<BoneName, Vector3> {
  const P = malePositions()
  const s = 0.935
  const armBones = new Set<BoneName>()
  for (const n of BODY_BONES) if (/^(shoulder|upperArm|lowerArm|hand|thumb|index|middle|ring|pinky)/.test(n)) armBones.add(n)
  // shift every arm bone so the shoulder joint is 0.86 as wide, keep the arm's own shape (x 0.95 lengths)
  const shoulderR = P.upperArmR.clone()
  for (const n of BODY_BONES) {
    const p = P[n]
    if (armBones.has(n)) {
      const sign = Math.sign(p.x) || 1
      const base = new Vector3(sign * shoulderR.x, shoulderR.y, shoulderR.z)
      const rel = p.clone().sub(base).multiplyScalar(0.95)
      const nb = new Vector3(base.x * 0.86, base.y * s, base.z * 0.94)
      if (n.startsWith('shoulder')) p.set(p.x * 0.86, p.y * s, p.z * 0.94)
      else p.copy(nb.add(rel))
    } else if (/Leg|foot|toes/.test(n)) {
      p.set(p.x * 1.04, p.y * s, p.z * 0.94)
    } else {
      p.set(p.x * 0.93, p.y * s, p.z * 0.94)
    }
  }
  return P
}

export function restPositions(gender: Gender): Record<BoneName, Vector3> {
  return gender === 'female' ? femalePositions() : malePositions()
}

export type ChainKind = 'hair' | 'cloth' | 'accessory'

export interface ChainParams {
  kind: ChainKind
  /** pull back toward the animated rest shape, 0..1 per step (hair 0.08, coat 0.04, chain 0.01) */
  stiffness?: number
  /** velocity damping 0..1 per step */
  damping?: number
  /** gravity scale (1 = full) */
  gravity?: number
  /** response to the environment wind (1 = like a flower petal) */
  wind?: number
  /** air drag against the body's own motion */
  drag?: number
  /** collision radius of the chain particles (m) */
  radius?: number
  /** collide with the body capsules (default true) */
  collide?: boolean
  /** chains sharing a group form a sheet (cape, coat tails): neighbours keep their spacing */
  group?: string
  /** left-to-right order inside the group */
  groupIndex?: number
  /** Inverted World: extra slow, weightless drift (hair floating against the wind) */
  supernatural?: number
}

export interface ChainSpec {
  name: string
  parent: Bone
  /** bones of the chain, root first; bones[i] is a child of bones[i-1] (bones[0] of parent) */
  bones: Bone[]
  /** bind-pose model-space joint positions, root first (bones.length + 1 entries: the last is the tip) */
  points: Vector3[]
  params: ChainParams
}

/**
 * Facial controls of one character. Writer: animator. Reader: body (eyelids, eyes, brows,
 * mouth). Ranges 0..1 unless noted.
 */
export interface FaceControls {
  /** 0 open .. 1 closed */
  blink: number
  /** gaze offset, -1..1 (x + = toward the character's right (+X), y + = up) */
  gazeX: number
  gazeY: number
  /** soft, peaceful smile */
  smile: number
  /** colder, sharper, serious expression (fallen form) */
  stern: number
  browRaise: number
  mouthOpen: number
}

export interface CharacterRig {
  gender: Gender
  face: FaceControls
  /** world transform of the character (position = feet, rotation.y = heading); parts' meshes go here */
  root: Group
  bones: Record<BoneName, Bone>
  /** bind-pose model-space joint positions of the body bones */
  rest: Record<BoneName, Vector3>
  /** every bone in skeleton order (body bones first, then chains in creation order) */
  list: Bone[]
  chains: ChainSpec[]
  /** set by finalize() */
  skeleton: Skeleton | null
  index(bone: BoneName | Bone): number
  /** Adds a secondary-motion chain; returns its bones (index via rig.index). */
  addChain(name: string, parent: BoneName | Bone, points: Vector3[], params: ChainParams): ChainSpec
  /** Creates the skeleton (call once, after every part was built) and binds the given meshes. */
  finalize(meshes: Iterable<SkinnedMesh>): Skeleton
  /** model-space bind position of any rig bone (body or chain) */
  bindPosition(bone: Bone, out: Vector3): Vector3
}

export function createRig(gender: Gender): CharacterRig {
  const rest = restPositions(gender)
  const root = new Group()
  root.name = `character-${gender}`
  const bones = {} as Record<BoneName, Bone>
  const list: Bone[] = []
  const bindPos = new Map<Bone, Vector3>()
  for (const name of BODY_BONES) {
    const b = new Bone()
    b.name = name
    bones[name] = b
    list.push(b)
    bindPos.set(b, rest[name].clone())
  }
  for (const name of BODY_BONES) {
    const b = bones[name]
    const parent = PARENT[name]
    if (parent) {
      bones[parent].add(b)
      b.position.copy(rest[name]).sub(rest[parent])
    } else {
      root.add(b)
      b.position.copy(rest[name])
    }
  }
  const chains: ChainSpec[] = []
  let skeleton: Skeleton | null = null
  const rig: CharacterRig = {
    gender,
    face: { blink: 0, gazeX: 0, gazeY: 0, smile: 0.25, stern: 0, browRaise: 0, mouthOpen: 0 },
    root,
    bones,
    rest,
    list,
    chains,
    get skeleton() {
      return skeleton
    },
    set skeleton(s) {
      skeleton = s
    },
    index(bone) {
      const b = typeof bone === 'string' ? bones[bone] : bone
      const i = list.indexOf(b)
      if (i < 0) throw new Error(`rig: unknown bone ${typeof bone === 'string' ? bone : bone.name}`)
      return i
    },
    addChain(name, parent, points, params) {
      if (skeleton) throw new Error('rig: addChain after finalize')
      if (points.length < 2) throw new Error('rig: a chain needs at least 2 points')
      const p = typeof parent === 'string' ? bones[parent] : parent
      const parentPos = bindPos.get(p)
      if (!parentPos) throw new Error(`rig: chain parent ${p.name} is not a rig bone`)
      const made: Bone[] = []
      let prev = p
      let prevPos = parentPos
      for (let i = 0; i < points.length - 1; i++) {
        const b = new Bone()
        b.name = `${name}_${i}`
        b.position.copy(points[i]).sub(prevPos)
        prev.add(b)
        list.push(b)
        bindPos.set(b, points[i].clone())
        made.push(b)
        prev = b
        prevPos = points[i]
      }
      const spec: ChainSpec = { name, parent: p, bones: made, points: points.map((q) => q.clone()), params }
      chains.push(spec)
      return spec
    },
    finalize(meshes) {
      if (skeleton) return skeleton
      root.updateMatrixWorld(true)
      // bind inverses in root (model) space, independent of where the root is
      const rootInv = new Matrix4().copy(root.matrixWorld).invert()
      const inverses = list.map((b) => new Matrix4().multiplyMatrices(rootInv, b.matrixWorld).invert())
      skeleton = new Skeleton(list, inverses)
      const identity = new Matrix4()
      for (const m of meshes) {
        m.bind(skeleton, identity)
        m.frustumCulled = false
      }
      return skeleton
    },
    bindPosition(bone, out) {
      const p = bindPos.get(bone)
      if (!p) throw new Error(`rig: unknown bone ${bone.name}`)
      return out.copy(p)
    },
  }
  return rig
}

// ---------------------------------------------------------------------------------
// Skinning helpers (shared by the body and every garment, so cloth deforms exactly
// like the skin under it and never clips through on bends).

/** Main deforming bones used by default (no fingers / eyes / jaw). */
export const DEFAULT_SKIN_BONES: BoneName[] = [
  'hips', 'spine', 'chest', 'upperChest', 'neck', 'head',
  'shoulderL', 'upperArmL', 'lowerArmL', 'handL', 'shoulderR', 'upperArmR', 'lowerArmR', 'handR',
  'upperLegL', 'lowerLegL', 'footL', 'toesL', 'upperLegR', 'lowerLegR', 'footR', 'toesR',
]

const LEAF_EXTENT: Partial<Record<BoneName, number>> = { head: 0.2, handL: 0.09, handR: 0.09, toesL: 0.06, toesR: 0.06, jaw: 0.05 }

/** Segment [head, tail] of a body bone in bind model space. */
export function boneSegment(rig: CharacterRig, name: BoneName, outA: Vector3, outB: Vector3): void {
  outA.copy(rig.rest[name])
  const tail = BONE_TAIL[name]
  if (tail) outB.copy(rig.rest[tail])
  else if (name.startsWith('hand')) outB.copy(outA).addScaledVector(name.endsWith('R') ? ARM_DIR_R : new Vector3(-ARM_DIR_R.x, ARM_DIR_R.y, 0), LEAF_EXTENT[name] ?? 0.05)
  else if (name.startsWith('toes')) outB.copy(outA).add(new Vector3(0, -0.01, -(LEAF_EXTENT[name] ?? 0.05)))
  else if (/2[LR]$/.test(name)) {
    const parent = PARENT[name]!
    outB.copy(outA).sub(rig.rest[parent]).normalize().multiplyScalar(0.03).add(outA)
  } else outB.copy(outA).add(new Vector3(0, LEAF_EXTENT[name] ?? 0.05, 0))
}

function segmentDistance(p: Vector3, a: Vector3, b: Vector3, tOut?: { t: number }): number {
  const abx = b.x - a.x
  const aby = b.y - a.y
  const abz = b.z - a.z
  const l2 = abx * abx + aby * aby + abz * abz
  let t = l2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2 : 0
  t = Math.min(1, Math.max(0, t))
  if (tOut) tOut.t = t
  const dx = p.x - (a.x + abx * t)
  const dy = p.y - (a.y + aby * t)
  const dz = p.z - (a.z + abz * t)
  return Math.sqrt(dx * dx + dy * dy + dz * dz)
}

export interface AutoSkinOptions {
  /** candidate body bones (default DEFAULT_SKIN_BONES) */
  bones?: BoneName[]
  /** extra rigid/chain bones with explicit segments (e.g. cape chains): [bone, headModel, tailModel] */
  extra?: Array<[Bone, Vector3, Vector3]>
  /** sharpness: higher = tighter joints (default 6) */
  power?: number
  /** forbid crossing the body's mid-plane (left bones never weigh x > +margin and vice versa) */
  sideMargin?: number
}

/**
 * Writes skinIndex / skinWeight (4 influences) from the distance of each bind-pose
 * vertex (geometry `position`, model space) to the candidate bone segments.
 */
export function autoSkin(geometry: BufferGeometry, rig: CharacterRig, opts: AutoSkinOptions = {}): void {
  const pos = geometry.getAttribute('position')
  const n = pos.count
  const names = opts.bones ?? DEFAULT_SKIN_BONES
  const power = opts.power ?? 6
  const margin = opts.sideMargin ?? 0.02
  const segs: Array<{ index: number; a: Vector3; b: Vector3; side: number }> = []
  for (const name of names) {
    const a = new Vector3()
    const b = new Vector3()
    boneSegment(rig, name, a, b)
    segs.push({ index: rig.index(name), a, b, side: name.endsWith('L') ? -1 : name.endsWith('R') ? 1 : 0 })
  }
  for (const [bone, a, b] of opts.extra ?? []) segs.push({ index: rig.index(bone), a: a.clone(), b: b.clone(), side: 0 })
  const idx = new Uint16Array(n * 4)
  const wts = new Float32Array(n * 4)
  const p = new Vector3()
  const best = [0, 0, 0, 0]
  const bestW = [0, 0, 0, 0]
  for (let i = 0; i < n; i++) {
    p.fromBufferAttribute(pos, i)
    bestW.fill(0)
    best.fill(0)
    for (const s of segs) {
      if (s.side < 0 && p.x > margin) continue
      if (s.side > 0 && p.x < -margin) continue
      const d = segmentDistance(p, s.a, s.b)
      const w = 1 / Math.pow(d * d + 1e-5, power * 0.5)
      // insert into the top 4
      for (let k = 0; k < 4; k++) {
        if (w > bestW[k]) {
          for (let m = 3; m > k; m--) {
            bestW[m] = bestW[m - 1]
            best[m] = best[m - 1]
          }
          bestW[k] = w
          best[k] = s.index
          break
        }
      }
    }
    const sum = bestW[0] + bestW[1] + bestW[2] + bestW[3] || 1
    for (let k = 0; k < 4; k++) {
      idx[i * 4 + k] = best[k]
      wts[i * 4 + k] = bestW[k] / sum
    }
  }
  geometry.setAttribute('skinIndex', new BufferAttribute(idx, 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(wts, 4))
}

/** Skins every vertex rigidly to one bone (accessories, eyes, sword pieces drawn as skinned meshes). */
export function rigidSkin(geometry: BufferGeometry, rig: CharacterRig, bone: BoneName | Bone): void {
  const n = geometry.getAttribute('position').count
  const idx = new Uint16Array(n * 4)
  const wts = new Float32Array(n * 4)
  const b = rig.index(bone)
  for (let i = 0; i < n; i++) {
    idx[i * 4] = b
    wts[i * 4] = 1
  }
  geometry.setAttribute('skinIndex', new BufferAttribute(idx, 4))
  geometry.setAttribute('skinWeight', new BufferAttribute(wts, 4))
}

let spreadCache: { rig: CharacterRig; dist: Map<BoneName, number> } | null = null

function boneGraphDistances(rig: CharacterRig): Map<BoneName, number> {
  if (spreadCache?.rig === rig) return spreadCache.dist
  // Dijkstra over the body skeleton from the right hand (the sword hand)
  const dist = new Map<BoneName, number>()
  for (const n of BODY_BONES) dist.set(n, Infinity)
  dist.set('handR', 0)
  const done = new Set<BoneName>()
  const neighbours = (n: BoneName): BoneName[] => {
    const out: BoneName[] = []
    const p = PARENT[n]
    if (p) out.push(p)
    for (const c of BODY_BONES) if (PARENT[c] === n) out.push(c)
    return out
  }
  for (;;) {
    let cur: BoneName | null = null
    let best = Infinity
    for (const n of BODY_BONES) if (!done.has(n) && dist.get(n)! < best) ((best = dist.get(n)!), (cur = n))
    if (!cur) break
    done.add(cur)
    for (const nb of neighbours(cur)) {
      const d = best + rig.rest[cur].distanceTo(rig.rest[nb])
      if (d < dist.get(nb)!) dist.set(nb, d)
    }
  }
  spreadCache = { rig, dist }
  return dist
}

/**
 * Writes the `aChSpread` attribute: path distance (m) along the body from the sword
 * hand (0 at the right palm, ~1.0 at the chest, ~2.3 at the far foot). The corruption
 * front (characterUniforms.uChSpread) sweeps these values. Sword geometry uses its own
 * NEGATIVE values (tip -1.0 .. hilt 0), so the blade corrupts first.
 */
export function computeSpread(geometry: BufferGeometry, rig: CharacterRig, offset = 0): void {
  const pos = geometry.getAttribute('position')
  const n = pos.count
  const dist = boneGraphDistances(rig)
  const out = new Float32Array(n)
  const p = new Vector3()
  const a = new Vector3()
  const b = new Vector3()
  const tt = { t: 0 }
  for (let i = 0; i < n; i++) {
    p.fromBufferAttribute(pos, i)
    let best = Infinity
    let value = 0
    for (const name of DEFAULT_SKIN_BONES) {
      boneSegment(rig, name, a, b)
      const d = segmentDistance(p, a, b, tt)
      if (d < best) {
        best = d
        const tail = BONE_TAIL[name]
        const dh = dist.get(name)!
        const dt = tail ? dist.get(tail)! : dh + a.distanceTo(b)
        const len = a.distanceTo(b)
        value = Math.min(dh + tt.t * len, dt + (1 - tt.t) * len) + d * 0.6
      }
    }
    out[i] = value + offset
  }
  geometry.setAttribute('aChSpread', new BufferAttribute(out, 1))
}

/** Convenience: collects SkinnedMeshes under objects (for rig.finalize). */
export function collectSkinned(objects: Iterable<Object3D>): SkinnedMesh[] {
  const out: SkinnedMesh[] = []
  for (const o of objects) o.traverse((c) => ((c as SkinnedMesh).isSkinnedMesh ? out.push(c as SkinnedMesh) : undefined))
  return out
}

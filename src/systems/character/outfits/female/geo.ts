import { BufferAttribute, BufferGeometry, Vector3, type Bone } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { autoSkin, computeSpread, rigidSkin, type BoneName, type CharacterRig, type ChainSpec } from '../../rig'
import type { QualityLevel } from '../../../../config/quality'

/**
 * Geometry helpers of the female outfit. Every piece carries the same custom attribute
 * set so pieces of one material merge into one SkinnedMesh:
 *   aFab vec4  material zone data (meaning per material, see materials.ts)
 *   aFx  vec4  growth / appear data (fabric+hair: s, lenCelestial, lenFallen, taper;
 *              metal+gems: pivot xyz, appear threshold)
 *   aOff vec3  collapse offset (fabric+hair: vertex - strand centre line)
 */
export type V4 = [number, number, number, number]

export interface GridSpec {
  /** vertices along v */
  rows: number
  /** vertices along u */
  cols: number
  /** wrap u (tubes) */
  closed?: boolean
  point(u: number, v: number, out: Vector3): void
  fab?(u: number, v: number, p: Vector3): V4
  fx?(u: number, v: number, p: Vector3): V4
  off?(u: number, v: number, p: Vector3, out: Vector3): void
  /** outward direction hint (winding is flipped when the normals point inward) */
  outward?(p: Vector3, out: Vector3): void
}

const ZERO4: V4 = [0, 0, 0, 0]

export function grid(spec: GridSpec): BufferGeometry {
  const { rows, cols } = spec
  const closed = !!spec.closed
  const n = rows * cols
  const pos = new Float32Array(n * 3)
  const fab = new Float32Array(n * 4)
  const fx = new Float32Array(n * 4)
  const off = new Float32Array(n * 3)
  const p = new Vector3()
  const o = new Vector3()
  for (let j = 0; j < rows; j++) {
    const v = rows > 1 ? j / (rows - 1) : 0
    for (let i = 0; i < cols; i++) {
      const u = closed ? i / cols : cols > 1 ? i / (cols - 1) : 0
      spec.point(u, v, p)
      const k = j * cols + i
      pos[k * 3] = p.x
      pos[k * 3 + 1] = p.y
      pos[k * 3 + 2] = p.z
      fab.set(spec.fab ? spec.fab(u, v, p) : ZERO4, k * 4)
      fx.set(spec.fx ? spec.fx(u, v, p) : ZERO4, k * 4)
      if (spec.off) {
        o.set(0, 0, 0)
        spec.off(u, v, p, o)
        off[k * 3] = o.x
        off[k * 3 + 1] = o.y
        off[k * 3 + 2] = o.z
      }
    }
  }
  const idx: number[] = []
  const cu = closed ? cols : cols - 1
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cu; i++) {
      const a = j * cols + i
      const b = j * cols + ((i + 1) % cols)
      const c = (j + 1) * cols + i
      const d = (j + 1) * cols + ((i + 1) % cols)
      idx.push(a, c, b, b, c, d)
    }
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('aFab', new BufferAttribute(fab, 4))
  g.setAttribute('aFx', new BufferAttribute(fx, 4))
  g.setAttribute('aOff', new BufferAttribute(off, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  if (spec.outward) orient(g, spec.outward)
  return g
}

/** flips the winding when most normals point against the hint */
export function orient(g: BufferGeometry, outward: (p: Vector3, out: Vector3) => void): void {
  const pos = g.getAttribute('position')
  const nor = g.getAttribute('normal')
  const p = new Vector3()
  const h = new Vector3()
  const nn = new Vector3()
  let s = 0
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i)
    outward(p, h)
    nn.fromBufferAttribute(nor, i)
    s += nn.dot(h)
  }
  if (s >= 0) return
  const index = g.getIndex()!
  const arr = index.array as Uint16Array | Uint32Array
  for (let i = 0; i < arr.length; i += 3) {
    const t = arr[i + 1]
    arr[i + 1] = arr[i + 2]
    arr[i + 2] = t
  }
  index.needsUpdate = true
  g.computeVertexNormals()
}

/** three primitive -> outfit piece (indexed, custom attributes, transformed) */
export function primitive(src: BufferGeometry, fab: V4, fx: V4 = ZERO4): BufferGeometry {
  const g = src
  if (!g.getIndex()) {
    const n = g.getAttribute('position').count
    const idx: number[] = []
    for (let i = 0; i < n; i++) idx.push(i)
    g.setIndex(idx)
  }
  g.deleteAttribute('uv')
  const n = g.getAttribute('position').count
  const a = new Float32Array(n * 4)
  const b = new Float32Array(n * 4)
  for (let i = 0; i < n; i++) {
    a.set(fab, i * 4)
    b.set(fx, i * 4)
  }
  g.setAttribute('aFab', new BufferAttribute(a, 4))
  g.setAttribute('aFx', new BufferAttribute(b, 4))
  g.setAttribute('aOff', new BufferAttribute(new Float32Array(n * 3), 3))
  if (!g.getAttribute('normal')) g.computeVertexNormals()
  return g
}

/** sets aFx = (pivot, threshold) on every vertex (metal / gem appear) */
export function setAppear(g: BufferGeometry, pivot: Vector3, threshold: number): BufferGeometry {
  const fx = g.getAttribute('aFx') as BufferAttribute
  for (let i = 0; i < fx.count; i++) fx.setXYZW(i, pivot.x, pivot.y, pivot.z, threshold)
  return g
}

export type SkinSpec =
  | { rigid: BoneName | Bone }
  | { bones?: BoneName[]; extra?: Array<[Bone, Vector3, Vector3]>; power?: number; sideMargin?: number }

/** skin weights + aChSpread (required on every character geometry) */
export function finish(g: BufferGeometry, rig: CharacterRig, skin: SkinSpec, spreadOffset = 0): BufferGeometry {
  if ('rigid' in skin) rigidSkin(g, rig, skin.rigid)
  else autoSkin(g, rig, { bones: skin.bones, extra: skin.extra, power: skin.power, sideMargin: skin.sideMargin })
  computeSpread(g, rig, spreadOffset)
  return g
}

export function merge(list: BufferGeometry[]): BufferGeometry {
  const ok = list.filter((g) => g.getAttribute('position').count > 0)
  const g = mergeGeometries(ok, false)
  if (!g) throw new Error('female outfit: merge failed (attribute mismatch)')
  for (const s of ok) s.dispose()
  return g
}

/** chain bones as autoSkin `extra` segments */
export function chainSegments(spec: ChainSpec, from = 0): Array<[Bone, Vector3, Vector3]> {
  const out: Array<[Bone, Vector3, Vector3]> = []
  for (let i = from; i < spec.bones.length; i++) out.push([spec.bones[i], spec.points[i], spec.points[i + 1]])
  return out
}

/** resolution scale per quality preset */
export function qualityScale(q: QualityLevel): number {
  return q === 'low' ? 0.5 : q === 'medium' ? 0.75 : q === 'ultra' ? 1.2 : 1
}

export function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

export function smooth(t: number): number {
  const x = Math.min(1, Math.max(0, t))
  return x * x * (3 - 2 * x)
}

/** Catmull-Rom point on a polyline (t 0..1 over the whole polyline) */
export function polyAt(pts: Vector3[], t: number, out: Vector3): Vector3 {
  const n = pts.length - 1
  const f = Math.min(Math.max(t, 0), 1) * n
  const i = Math.min(Math.floor(f), n - 1)
  const k = f - i
  const p0 = pts[Math.max(i - 1, 0)]
  const p1 = pts[i]
  const p2 = pts[i + 1]
  const p3 = pts[Math.min(i + 2, n)]
  const k2 = k * k
  const k3 = k2 * k
  out.set(0, 0, 0)
  out.addScaledVector(p0, -0.5 * k3 + k2 - 0.5 * k)
  out.addScaledVector(p1, 1.5 * k3 - 2.5 * k2 + 1)
  out.addScaledVector(p2, -1.5 * k3 + 2 * k2 + 0.5 * k)
  out.addScaledVector(p3, 0.5 * k3 - 0.5 * k2)
  return out
}

/** resamples a polyline into `count` points evenly spaced by arc length */
export function resample(pts: Vector3[], count: number): Vector3[] {
  const dense: Vector3[] = []
  const tmp = new Vector3()
  const N = 120
  for (let i = 0; i <= N; i++) dense.push(polyAt(pts, i / N, tmp).clone())
  const acc = [0]
  for (let i = 1; i < dense.length; i++) acc.push(acc[i - 1] + dense[i].distanceTo(dense[i - 1]))
  const total = acc[acc.length - 1]
  const out: Vector3[] = []
  let j = 0
  for (let k = 0; k < count; k++) {
    const target = (total * k) / (count - 1)
    while (j < acc.length - 2 && acc[j + 1] < target) j++
    const seg = acc[j + 1] - acc[j] || 1
    const f = (target - acc[j]) / seg
    out.push(dense[j].clone().lerp(dense[j + 1], Math.min(Math.max(f, 0), 1)))
  }
  return out
}

export function polyLength(pts: Vector3[]): number {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += pts[i].distanceTo(pts[i - 1])
  return s
}

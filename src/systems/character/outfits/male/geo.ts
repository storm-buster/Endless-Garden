import { BufferAttribute, BufferGeometry, Vector3 } from 'three'
import { autoSkin, computeSpread, type AutoSkinOptions, type CharacterRig } from '../../rig'

/**
 * Small build-time geometry accumulator for the male outfit (positions, a generic
 * vec4 `aM` (garment uv / growth params), `aCenter` (collapse anchor for growth) and
 * per-range skin weights). Everything here runs once at mount.
 */
export type V3 = [number, number, number]
export type V4 = [number, number, number, number]

export interface VertexSpec {
  p: V3
  m?: V4
  c?: V3
  /** hair only: fallen flow (xyz) + layer / strand kind (w); attribute `aH` */
  h?: V4
}

export interface Range {
  start: number
  end: number
}

export class Geo {
  pos: number[] = []
  m: number[] = []
  c: number[] = []
  h: number[] = []
  si: number[] = []
  sw: number[] = []
  idx: number[] = []

  get count(): number {
    return this.pos.length / 3
  }

  vert(v: VertexSpec): number {
    const i = this.count
    this.pos.push(v.p[0], v.p[1], v.p[2])
    const m = v.m ?? [0, 0, 0, 0]
    this.m.push(m[0], m[1], m[2], m[3])
    const c = v.c ?? v.p
    this.c.push(c[0], c[1], c[2])
    const h = v.h ?? [0, 0, 0, 0]
    this.h.push(h[0], h[1], h[2], h[3])
    this.si.push(0, 0, 0, 0)
    this.sw.push(1, 0, 0, 0)
    return i
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }

  /**
   * Grid of (rows+1) x (cols(+1)) vertices; fn(i, j) with i along rows (0..rows), j
   * across (0..cols, or 0..cols-1 when closed). `out` = rough outward direction used to
   * orient the triangles.
   */
  grid(rows: number, cols: number, fn: (i: number, j: number) => VertexSpec, opts: { closed?: boolean; out?: (p: V3) => V3 } = {}): Range {
    const start = this.count
    const nc = opts.closed ? cols : cols + 1
    for (let i = 0; i <= rows; i++) for (let j = 0; j < nc; j++) this.vert(fn(i, j))
    const id = (i: number, j: number) => start + i * nc + (opts.closed ? j % cols : j)
    // orientation test at the middle cell
    let flip = false
    if (opts.out) {
      const i0 = Math.floor(rows / 2)
      const j0 = Math.floor(cols / 2)
      const a = this.p(id(i0, j0))
      const b = this.p(id(i0 + 1, j0))
      const c = this.p(id(i0, j0 + 1))
      const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a))
      const o = opts.out([a.x, a.y, a.z])
      flip = n.x * o[0] + n.y * o[1] + n.z * o[2] < 0
    }
    for (let i = 0; i < rows; i++) {
      for (let j = 0; j < cols; j++) {
        const a = id(i, j)
        const b = id(i + 1, j)
        const c = id(i, j + 1)
        const d = id(i + 1, j + 1)
        if (flip) {
          this.tri(a, c, b)
          this.tri(b, c, d)
        } else {
          this.tri(a, b, c)
          this.tri(b, d, c)
        }
      }
    }
    return { start, end: this.count }
  }

  p(i: number, out = new Vector3()): Vector3 {
    return out.set(this.pos[i * 3], this.pos[i * 3 + 1], this.pos[i * 3 + 2])
  }

  /** autoSkin on a vertex range (same weights the skin under it gets) */
  skinAuto(rig: CharacterRig, r: Range, opts: AutoSkinOptions = {}): void {
    const n = r.end - r.start
    if (n <= 0) return
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos.slice(r.start * 3, r.end * 3)), 3))
    autoSkin(g, rig, opts)
    const si = g.getAttribute('skinIndex').array as ArrayLike<number>
    const sw = g.getAttribute('skinWeight').array as ArrayLike<number>
    for (let k = 0; k < n * 4; k++) {
      this.si[r.start * 4 + k] = si[k]
      this.sw[r.start * 4 + k] = sw[k]
    }
    g.dispose()
  }

  skinRigid(boneIndex: number, r: Range): void {
    for (let i = r.start; i < r.end; i++) {
      this.si.splice(i * 4, 4, boneIndex, 0, 0, 0)
      this.sw.splice(i * 4, 4, 1, 0, 0, 0)
    }
  }

  /** explicit weights for one vertex (up to 4 influences, normalised here) */
  setWeights(i: number, list: Array<[number, number]>): void {
    const l = list.filter((e) => e[1] > 1e-4).sort((a, b) => b[1] - a[1])
    // merge duplicates
    const merged: Array<[number, number]> = []
    for (const [b, w] of l) {
      const e = merged.find((x) => x[0] === b)
      if (e) e[1] += w
      else merged.push([b, w])
    }
    merged.sort((a, b) => b[1] - a[1])
    const top = merged.slice(0, 4)
    const sum = top.reduce((s, e) => s + e[1], 0) || 1
    for (let k = 0; k < 4; k++) {
      this.si[i * 4 + k] = top[k]?.[0] ?? 0
      this.sw[i * 4 + k] = top[k] ? top[k][1] / sum : 0
    }
    if (!top.length) this.sw[i * 4] = 1
  }

  weights(i: number): Array<[number, number]> {
    const out: Array<[number, number]> = []
    for (let k = 0; k < 4; k++) if (this.sw[i * 4 + k] > 0) out.push([this.si[i * 4 + k], this.sw[i * 4 + k]])
    return out
  }

  build(rig: CharacterRig): BufferGeometry {
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(this.pos), 3))
    g.setAttribute('aM', new BufferAttribute(new Float32Array(this.m), 4))
    g.setAttribute('aCenter', new BufferAttribute(new Float32Array(this.c), 3))
    g.setAttribute('aH', new BufferAttribute(new Float32Array(this.h), 4))
    g.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(this.si), 4))
    g.setAttribute('skinWeight', new BufferAttribute(new Float32Array(this.sw), 4))
    g.setIndex(this.idx)
    g.computeVertexNormals()
    computeSpread(g, rig)
    g.computeBoundingSphere()
    return g
  }
}

export const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

/** deterministic hash 0..1 */
export function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return s - Math.floor(s)
}

/**
 * Weights of a point at parameter `s` (0 = chain root .. 1 = chain tip) on a chain of
 * bones (tent blend between bone centres), scaled by `w`.
 */
export function chainWeights(bones: number[], s: number, w: number, out: Array<[number, number]>): void {
  const n = bones.length
  const f = Math.min(n - 1, Math.max(0, s * n - 0.5))
  const k = Math.floor(f)
  const t = f - k
  out.push([bones[k], w * (1 - t)])
  if (k + 1 < n) out.push([bones[k + 1], w * t])
}

/** Ring frame for a tube along `dir`: side (rx) and front (rz) unit vectors. */
export function limbFrame(dir: Vector3, front = new Vector3(0, 0, -1)): { side: Vector3; front: Vector3 } {
  const f = front.clone().addScaledVector(dir, -front.dot(dir))
  if (f.lengthSq() < 1e-6) f.set(0, 0, -1).addScaledVector(dir, dir.z)
  if (f.lengthSq() < 1e-6) f.set(1, 0, 0).addScaledVector(dir, -dir.x)
  f.normalize()
  const side = new Vector3().crossVectors(f, dir).normalize()
  return { side, front: f }
}

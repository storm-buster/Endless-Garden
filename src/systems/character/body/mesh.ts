import { BufferAttribute, BufferGeometry, Vector3 } from 'three'

/**
 * Small procedural-mesh toolkit for the body: indexed ring grids (smooth normals, wrap
 * around), auto-oriented outward, optional fan caps, and a merge that keeps skinning
 * and relative morph deltas.
 */
export type RingFn = (row: number, col: number, out: Vector3) => void

export interface GridOptions {
  rows: number
  cols: number
  /** point of ring `row`, column `col` (cols wrap around) */
  fn: RingFn
  capStart?: boolean
  capEnd?: boolean
}

export function ringGrid(o: GridOptions): BufferGeometry {
  const { rows, cols } = o
  const extra = (o.capStart ? 1 : 0) + (o.capEnd ? 1 : 0)
  const pos = new Float32Array((rows * cols + extra) * 3)
  const v = new Vector3()
  for (let i = 0; i < rows; i++)
    for (let j = 0; j < cols; j++) {
      o.fn(i, j, v)
      const k = (i * cols + j) * 3
      pos[k] = v.x
      pos[k + 1] = v.y
      pos[k + 2] = v.z
    }
  const centre = (row: number, out: Vector3) => {
    out.set(0, 0, 0)
    for (let j = 0; j < cols; j++) {
      const k = (row * cols + j) * 3
      out.x += pos[k]
      out.y += pos[k + 1]
      out.z += pos[k + 2]
    }
    return out.multiplyScalar(1 / cols)
  }
  const idx: number[] = []
  // orientation: cross(dCol, dRow) must point away from the ring centre
  const c0 = centre(Math.min(1, rows - 1), new Vector3())
  const r0 = Math.min(1, rows - 2)
  const a = new Vector3().fromArray(pos, (r0 * cols) * 3)
  const b = new Vector3().fromArray(pos, (r0 * cols + 1) * 3)
  const c = new Vector3().fromArray(pos, ((r0 + 1) * cols) * 3)
  const n = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a))
  const out = new Vector3().subVectors(a, centre(r0, new Vector3()))
  const flip = n.dot(out) < 0
  void c0
  const tri = (p: number, q: number, r: number) => (flip ? idx.push(p, r, q) : idx.push(p, q, r))
  for (let i = 0; i < rows - 1; i++)
    for (let j = 0; j < cols; j++) {
      const j1 = (j + 1) % cols
      const p00 = i * cols + j
      const p01 = i * cols + j1
      const p10 = (i + 1) * cols + j
      const p11 = (i + 1) * cols + j1
      tri(p00, p01, p10)
      tri(p01, p11, p10)
    }
  let next = rows * cols
  if (o.capStart) {
    const cc = centre(0, v)
    pos.set([cc.x, cc.y, cc.z], next * 3)
    for (let j = 0; j < cols; j++) tri(next, (j + 1) % cols, j)
    next++
  }
  if (o.capEnd) {
    const cc = centre(rows - 1, v)
    pos.set([cc.x, cc.y, cc.z], next * 3)
    const base = (rows - 1) * cols
    for (let j = 0; j < cols; j++) tri(next, base + j, base + ((j + 1) % cols))
    next++
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

/** Merges skinned pieces (position/normal/skinIndex/skinWeight + optional userData.morph deltas). */
export function mergePieces(pieces: BufferGeometry[], morphCount: number): BufferGeometry {
  let nv = 0
  let ni = 0
  for (const p of pieces) {
    nv += p.getAttribute('position').count
    ni += p.getIndex()!.count
  }
  const pos = new Float32Array(nv * 3)
  const nrm = new Float32Array(nv * 3)
  const si = new Uint16Array(nv * 4)
  const sw = new Float32Array(nv * 4)
  const idx = new Uint32Array(ni)
  const morph: Float32Array[] = []
  for (let m = 0; m < morphCount; m++) morph.push(new Float32Array(nv * 3))
  let ov = 0
  let oi = 0
  for (const p of pieces) {
    const n = p.getAttribute('position').count
    pos.set(p.getAttribute('position').array as Float32Array, ov * 3)
    nrm.set(p.getAttribute('normal').array as Float32Array, ov * 3)
    si.set(p.getAttribute('skinIndex').array as Uint16Array, ov * 4)
    sw.set(p.getAttribute('skinWeight').array as Float32Array, ov * 4)
    const src = p.getIndex()!.array
    for (let k = 0; k < src.length; k++) idx[oi + k] = src[k] + ov
    const pm = p.userData.morph as Float32Array[] | undefined
    if (pm) for (let m = 0; m < Math.min(morphCount, pm.length); m++) morph[m].set(pm[m], ov * 3)
    ov += n
    oi += src.length
    p.dispose()
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new BufferAttribute(pos, 3))
  g.setAttribute('normal', new BufferAttribute(nrm, 3))
  g.setAttribute('skinIndex', new BufferAttribute(si, 4))
  g.setAttribute('skinWeight', new BufferAttribute(sw, 4))
  g.setIndex(new BufferAttribute(idx, 1))
  if (morphCount > 0) {
    g.morphAttributes.position = morph.map((a) => new BufferAttribute(a, 3))
    g.morphTargetsRelative = true
  }
  return g
}

/** inverse-CDF warped samples of [a0, a1) (count n) for a density function */
export function warpSamples(n: number, a0: number, a1: number, density: (a: number) => number, closed: boolean): number[] {
  const steps = 2048
  const cdf = new Float64Array(steps + 1)
  for (let i = 0; i < steps; i++) {
    const a = a0 + ((i + 0.5) / steps) * (a1 - a0)
    cdf[i + 1] = cdf[i] + density(a)
  }
  const total = cdf[steps]
  const out: number[] = []
  const m = closed ? n : n - 1
  let k = 0
  for (let s = 0; s < n; s++) {
    const target = (s / m) * total
    while (k < steps && cdf[k + 1] < target) k++
    const f = k >= steps ? 1 : (target - cdf[k]) / Math.max(1e-12, cdf[k + 1] - cdf[k])
    out.push(a0 + ((k + Math.min(1, Math.max(0, f))) / steps) * (a1 - a0))
  }
  return out
}

export function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

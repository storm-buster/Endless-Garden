import { BufferGeometry, Color, Float32BufferAttribute, Uint16BufferAttribute, Uint32BufferAttribute, Vector3 } from 'three'

/**
 * Procedural plant geometry toolkit.
 *
 * Every plant geometry in the garden is built with a `GeoBuilder` so all species share
 * one vertex format (consumed by the shared flower material):
 *
 *   position  vec3   object space, metres, root at (0,0,0), +Y up, built at the
 *                    species' reference height (instances scale it ±20 %)
 *   normal    vec3   unit normal (petals/leaves are single surfaces rendered double-sided)
 *   color     vec3   LINEAR rgb. For petals (part 1) it is a *multiplier* applied to the
 *                    per-instance petal colour (shade gradient, blotches, veins)
 *   aPart     float  0 = stem / leaf (green parts), 1 = petal (tinted, translucent, dew),
 *                    2 = flower centre / anthers / buds (colour as authored)
 *   aBend     float  0 at the ground … 1 at the plant's reference height (computed from y)
 *   aSway     float  0 … 1 extra fast flutter weight (petal tips, leaf tips, nodding heads)
 */
export const PART_STEM = 0
export const PART_PETAL = 1
export const PART_CENTRE = 2

export type ColorFn = (t: number, u?: number) => Color
export type NumFn = (t: number) => number

const _t = new Vector3()
const _a = new Vector3()
const _b = new Vector3()
const _n = new Vector3()

export class GeoBuilder {
  private pos: number[] = []
  private nrm: number[] = []
  private col: number[] = []
  private part: number[] = []
  private sway: number[] = []
  private idx: number[] = []

  get vertexCount(): number {
    return this.pos.length / 3
  }

  get triangleCount(): number {
    return this.idx.length / 3
  }

  /** Adds a vertex and returns its index. */
  vertex(p: Vector3, n: Vector3, c: Color, part: number, sway = 0): number {
    this.pos.push(p.x, p.y, p.z)
    const l = Math.hypot(n.x, n.y, n.z) || 1
    this.nrm.push(n.x / l, n.y / l, n.z / l)
    this.col.push(c.r, c.g, c.b)
    this.part.push(part)
    this.sway.push(Math.min(1, Math.max(0, sway)))
    return this.pos.length / 3 - 1
  }

  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }

  quad(a: number, b: number, c: number, d: number): void {
    // a-b-c-d counter-clockwise
    this.idx.push(a, b, c, a, c, d)
  }

  /**
   * Finalises the geometry. `height` is the reference plant height used to derive aBend.
   */
  build(height: number): BufferGeometry {
    const count = this.vertexCount
    const bend = new Float32Array(count)
    for (let i = 0; i < count; i++) bend[i] = Math.min(1, Math.max(0, this.pos[i * 3 + 1] / height))
    const g = new BufferGeometry()
    g.setAttribute('position', new Float32BufferAttribute(this.pos, 3))
    g.setAttribute('normal', new Float32BufferAttribute(this.nrm, 3))
    g.setAttribute('color', new Float32BufferAttribute(this.col, 3))
    g.setAttribute('aPart', new Float32BufferAttribute(this.part, 1))
    g.setAttribute('aBend', new Float32BufferAttribute(bend, 1))
    g.setAttribute('aSway', new Float32BufferAttribute(this.sway, 1))
    g.setIndex(count > 65535 ? new Uint32BufferAttribute(this.idx, 1) : new Uint16BufferAttribute(this.idx, 1))
    g.computeBoundingSphere()
    g.computeBoundingBox()
    return g
  }
}

/** Orthonormal frame (tangent t, side s, normal n) from a direction and an up hint. */
export function frameFromDir(dir: Vector3, upHint: Vector3 = new Vector3(0, 1, 0)) {
  const t = dir.clone().normalize()
  let s = new Vector3().crossVectors(upHint, t)
  if (s.lengthSq() < 1e-8) s = new Vector3().crossVectors(new Vector3(1, 0, 0), t)
  s.normalize()
  const n = new Vector3().crossVectors(t, s).normalize()
  return { t, s, n }
}

/** Quadratic Bézier point. */
export function bezier2(p0: Vector3, p1: Vector3, p2: Vector3, t: number, out = new Vector3()): Vector3 {
  const u = 1 - t
  return out
    .copy(p0)
    .multiplyScalar(u * u)
    .addScaledVector(p1, 2 * u * t)
    .addScaledVector(p2, t * t)
}

/** Cubic Bézier point. */
export function bezier3(p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3, t: number, out = new Vector3()): Vector3 {
  const u = 1 - t
  return out
    .copy(p0)
    .multiplyScalar(u * u * u)
    .addScaledVector(p1, 3 * u * u * t)
    .addScaledVector(p2, 3 * u * t * t)
    .addScaledVector(p3, t * t * t)
}

/** Samples `n + 1` points along a curve function t ∈ [0, 1]. */
export function samplePath(fn: (t: number, out: Vector3) => Vector3, n: number): Vector3[] {
  const pts: Vector3[] = []
  for (let i = 0; i <= n; i++) pts.push(fn(i / n, new Vector3()))
  return pts
}

/**
 * Generalised cylinder along a polyline (stems, flower spikes). Uses parallel-transport
 * frames, so there is no twisting. Open ends (stems disappear into flowers/the ground).
 */
export function tube(
  b: GeoBuilder,
  path: Vector3[],
  radius: number | NumFn,
  radial: number,
  color: Color | ColorFn,
  part = PART_STEM,
  sway: number | NumFn = 0,
): void {
  const rings: number[][] = []
  const n = path.length
  let normal = new Vector3()
  const tangent = new Vector3()
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1)
    if (i < n - 1) tangent.subVectors(path[i + 1], path[i]).normalize()
    else tangent.subVectors(path[i], path[i - 1]).normalize()
    if (i === 0) {
      normal = frameFromDir(tangent, new Vector3(0, 0, 1)).s
    } else {
      // parallel transport: remove the tangent component and renormalise
      normal.addScaledVector(tangent, -normal.dot(tangent)).normalize()
    }
    const binormal = new Vector3().crossVectors(tangent, normal).normalize()
    const r = typeof radius === 'number' ? radius : radius(t)
    const c = color instanceof Color ? color : color(t)
    const sw = typeof sway === 'number' ? sway : sway(t)
    const ring: number[] = []
    for (let k = 0; k < radial; k++) {
      const a = (k / radial) * Math.PI * 2
      _n.copy(normal)
        .multiplyScalar(Math.cos(a))
        .addScaledVector(binormal, Math.sin(a))
      _a.copy(path[i]).addScaledVector(_n, r)
      ring.push(b.vertex(_a, _n, c, part, sw))
    }
    rings.push(ring)
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < radial; k++) {
      const k1 = (k + 1) % radial
      b.quad(rings[i][k], rings[i][k1], rings[i + 1][k1], rings[i + 1][k])
    }
  }
}

export interface StripOptions {
  /** centreline points */
  path: Vector3[]
  /** half-width at each point (same length as path) or a function of t */
  halfWidth: number[] | NumFn
  /** side direction (constant) or per point; defaults to a horizontal side */
  side?: Vector3 | Vector3[]
  /** V-fold: lifts the edges along the normal (0 = flat) — gives leaves/blades a keel */
  fold?: number
  color: Color | ColorFn
  part?: number
  sway?: number | NumFn
  /** vertices across the strip (2 = flat quad strip, 3 = with a midrib) */
  across?: 2 | 3
}

/**
 * A ribbon along a path (leaves, grass blades, sepals, thin petals). Rendered
 * double-sided by the material, so one surface is enough.
 */
export function strip(b: GeoBuilder, o: StripOptions): void {
  const { path } = o
  const n = path.length
  const across = o.across ?? 3
  const rows: number[][] = []
  const tangent = new Vector3()
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0 : i / (n - 1)
    if (i < n - 1) tangent.subVectors(path[i + 1], path[i]).normalize()
    else tangent.subVectors(path[i], path[i - 1]).normalize()
    let side: Vector3
    if (Array.isArray(o.side)) side = o.side[i].clone()
    else if (o.side) side = o.side.clone()
    else side = frameFromDir(tangent).s
    side.addScaledVector(tangent, -side.dot(tangent)).normalize()
    const normal = new Vector3().crossVectors(side, tangent).normalize()
    const hw = Array.isArray(o.halfWidth) ? o.halfWidth[i] : o.halfWidth(t)
    const c = o.color instanceof Color ? o.color : o.color(t)
    const sw = o.sway === undefined ? 0 : typeof o.sway === 'number' ? o.sway : o.sway(t)
    const fold = (o.fold ?? 0) * hw
    const row: number[] = []
    const us = across === 3 ? [-1, 0, 1] : [-1, 1]
    for (const u of us) {
      _a.copy(path[i]).addScaledVector(side, u * hw).addScaledVector(normal, Math.abs(u) * fold)
      // normal tilts outward on folded strips
      _b.copy(normal).addScaledVector(side, -u * (o.fold ?? 0) * 0.8)
      row.push(b.vertex(_a, _b, c, o.part ?? PART_STEM, sw))
    }
    rows.push(row)
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < rows[i].length - 1; k++) {
      b.quad(rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k])
    }
  }
}

export interface PetalOptions {
  /** attachment point */
  origin: Vector3
  /** direction the petal extends (unit) */
  dir: Vector3
  /** the petal's "up" (normal of its face, before cupping) */
  up: Vector3
  length: number
  width: number
  /** width profile along the petal (t 0 base … 1 tip), returns 0..1 */
  profile?: NumFn
  /** cupping across the width (positive lifts edges toward `up`) */
  cup?: number
  /** curl along the length (positive bends the tip toward `up`) */
  curl?: number
  /** small random waviness (poppy crinkle), metres */
  crinkle?: number
  /** notch depth at the tip (cosmos), 0..1 of length */
  notch?: number
  /** grid resolution: [along, across] (across must be ≥ 2) */
  segments?: [number, number]
  /** colour multiplier at (t along, u across −1..1) */
  color: Color | ColorFn
  part?: number
  /** flutter weight along t */
  sway?: number | NumFn
  /** deterministic random source for crinkle */
  rand?: () => number
}

/** A curved petal surface (grid). */
export function petal(b: GeoBuilder, o: PetalOptions): void {
  const [nl, nw] = o.segments ?? [4, 3]
  const profile = o.profile ?? ((t: number) => Math.sin(Math.PI * Math.min(1, t * 0.95 + 0.05)) ** 0.7)
  const dir = o.dir.clone().normalize()
  const up = o.up.clone().addScaledVector(dir, -o.up.dot(dir)).normalize()
  const side = new Vector3().crossVectors(up, dir).normalize()
  const cup = o.cup ?? 0
  const curl = o.curl ?? 0
  const crinkle = o.crinkle ?? 0
  const notch = o.notch ?? 0
  const rand = o.rand ?? Math.random
  const phases = [rand() * 6.28, rand() * 6.28, rand() * 6.28]
  const grid: Vector3[][] = []
  for (let i = 0; i <= nl; i++) {
    const t = i / nl
    const row: Vector3[] = []
    for (let k = 0; k <= nw; k++) {
      const u = (k / nw) * 2 - 1
      const w = o.width * 0.5 * profile(t)
      let along = o.length * t
      if (notch > 0) along -= o.length * notch * Math.max(0, t - 0.75) * 4 * (1 - Math.abs(u)) * 0.5
      const lift = cup * u * u * w + curl * t * t * o.length
      const wave = crinkle * Math.sin(u * 5 + phases[0] + t * 7) * Math.sin(t * 9 + phases[1]) * t
      row.push(
        new Vector3()
          .copy(o.origin)
          .addScaledVector(dir, along)
          .addScaledVector(side, u * w)
          .addScaledVector(up, lift + wave),
      )
    }
    grid.push(row)
  }
  // normals from the grid
  const ids: number[][] = []
  for (let i = 0; i <= nl; i++) {
    const row: number[] = []
    for (let k = 0; k <= nw; k++) {
      const p = grid[i][k]
      const pa = grid[Math.min(nl, i + 1)][k]
      const pb = grid[Math.max(0, i - 1)][k]
      const pc = grid[i][Math.min(nw, k + 1)]
      const pd = grid[i][Math.max(0, k - 1)]
      _t.subVectors(pa, pb)
      _a.subVectors(pc, pd)
      _n.crossVectors(_a, _t)
      if (_n.lengthSq() < 1e-12) _n.copy(up)
      if (_n.dot(up) < 0) _n.negate()
      const t = i / nl
      const u = (k / nw) * 2 - 1
      const c = o.color instanceof Color ? o.color : o.color(t, u)
      const sw = o.sway === undefined ? 0.6 * t : typeof o.sway === 'number' ? o.sway : o.sway(t)
      row.push(b.vertex(p, _n, c, o.part ?? PART_PETAL, sw))
    }
    ids.push(row)
  }
  // wound so the face normal (dir × side = up) agrees with the vertex normals; on the
  // double-sided material a mismatch would flip the shading normal away from the viewer
  for (let i = 0; i < nl; i++) {
    for (let k = 0; k < nw; k++) {
      b.quad(ids[i][k], ids[i + 1][k], ids[i + 1][k + 1], ids[i][k + 1])
    }
  }
}

/**
 * A disc or dome (flower centres). `dome` > 0 raises the centre along `normal`.
 */
export function disc(
  b: GeoBuilder,
  center: Vector3,
  normal: Vector3,
  radius: number,
  segments: number,
  color: Color | ColorFn,
  part = PART_CENTRE,
  dome = 0,
  rings = 1,
): void {
  const { s, n: s2 } = frameFromDir(normal)
  const nrm = normal.clone().normalize()
  const centreId = b.vertex(_a.copy(center).addScaledVector(nrm, dome), nrm, color instanceof Color ? color : color(0), part, 0.3)
  let prev: number[] = []
  for (let r = 1; r <= rings; r++) {
    const rr = r / rings
    const ring: number[] = []
    for (let k = 0; k < segments; k++) {
      const a = (k / segments) * Math.PI * 2
      _b.copy(s).multiplyScalar(Math.cos(a)).addScaledVector(s2, Math.sin(a))
      const h = dome * (1 - rr * rr)
      _a.copy(center).addScaledVector(_b, radius * rr).addScaledVector(nrm, h)
      _n.copy(nrm).addScaledVector(_b, dome > 0 ? (2 * dome * rr) / Math.max(radius, 1e-4) : 0)
      ring.push(b.vertex(_a, _n, color instanceof Color ? color : color(rr), part, 0.3))
    }
    for (let k = 0; k < segments; k++) {
      const k1 = (k + 1) % segments
      if (r === 1) b.tri(centreId, ring[k], ring[k1])
      else b.quad(prev[k], ring[k], ring[k1], prev[k1])
    }
    prev = ring
  }
}

const ICO_T = (1 + Math.sqrt(5)) / 2
const OCTA: [number, number, number][] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
]
const OCTA_F: [number, number, number][] = [
  [0, 2, 4],
  [4, 2, 1],
  [1, 2, 5],
  [5, 2, 0],
  [4, 3, 0],
  [1, 3, 4],
  [5, 3, 1],
  [0, 3, 5],
]
const ICO: [number, number, number][] = [
  [-1, ICO_T, 0],
  [1, ICO_T, 0],
  [-1, -ICO_T, 0],
  [1, -ICO_T, 0],
  [0, -1, ICO_T],
  [0, 1, ICO_T],
  [0, -1, -ICO_T],
  [0, 1, -ICO_T],
  [ICO_T, 0, -1],
  [ICO_T, 0, 1],
  [-ICO_T, 0, -1],
  [-ICO_T, 0, 1],
]
const ICO_F: [number, number, number][] = [
  [0, 11, 5],
  [0, 5, 1],
  [0, 1, 7],
  [0, 7, 10],
  [0, 10, 11],
  [1, 5, 9],
  [5, 11, 4],
  [11, 10, 2],
  [10, 7, 6],
  [7, 1, 8],
  [3, 9, 4],
  [3, 4, 2],
  [3, 2, 6],
  [3, 6, 8],
  [3, 8, 9],
  [4, 9, 5],
  [2, 4, 11],
  [6, 2, 10],
  [8, 6, 7],
  [9, 8, 1],
]

/**
 * Small closed blob (florets, buds, anthers). detail 0 = octahedron (8 tris),
 * 1 = icosahedron (20 tris). `scale` stretches it (e.g. elongated buds).
 */
export function blob(
  b: GeoBuilder,
  center: Vector3,
  radius: number,
  color: Color,
  part = PART_CENTRE,
  detail: 0 | 1 = 0,
  scale: Vector3 = new Vector3(1, 1, 1),
  sway = 0.4,
): void {
  const verts = detail === 0 ? OCTA : ICO
  const faces = detail === 0 ? OCTA_F : ICO_F
  const ids = verts.map(([x, y, z]) => {
    _n.set(x, y, z).normalize()
    _a.copy(_n).multiply(scale).multiplyScalar(radius).add(center)
    _b.copy(_n).divide(scale).normalize()
    return b.vertex(_a, _b, color, part, sway)
  })
  for (const [i, j, k] of faces) b.tri(ids[i], ids[j], ids[k])
}

/** Linear-space colour from sRGB hex, optionally scaled. */
export function lin(hex: string, k = 1): Color {
  return new Color().setStyle(hex).multiplyScalar(k)
}

/** Mix two colours (returns a new Color). */
export function mixColor(a: Color, b: Color, t: number): Color {
  return a.clone().lerp(b, t)
}

/** Rotates a vector around +Y. */
export function rotY(v: Vector3, angle: number, out = new Vector3()): Vector3 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return out.set(v.x * c + v.z * s, v.y, -v.x * s + v.z * c)
}

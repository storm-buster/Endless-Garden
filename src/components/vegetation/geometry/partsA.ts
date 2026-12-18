import { Color, Vector3 } from 'three'
import { GeoBuilder, PART_PETAL, PART_STEM, type NumFn } from './kit'
import { mulberry32 } from '../../../utils/math'

/**
 * Shared helpers for the lavender / poppy / daisy / cosmos / cornflower builders.
 *
 * Every builder first draws a LOD-independent *layout* (stem curves, head axes, petal
 * angles, leaf placements) from one seeded stream, then samples it at the resolution of
 * the requested LOD. LOD 0/1/2 of a species therefore share the same silhouette and the
 * switch between them does not visibly re-pose the plant.
 */

export const UP = new Vector3(0, 1, 0)

/** Seeded random stream (mulberry32). */
export class Rng {
  private f: () => number
  constructor(seed: number) {
    this.f = mulberry32(seed)
  }
  next(): number {
    return this.f()
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.f()
  }
  /** −1 … 1 */
  signed(): number {
    return this.f() * 2 - 1
  }
  /** v × (1 ± k) */
  jitter(v: number, k: number): number {
    return v * (1 + this.signed() * k)
  }
}

/** Two unit vectors perpendicular to `axis` (and to each other), rotated by `angle`. */
export function perpBasis(axis: Vector3, angle = 0): [Vector3, Vector3] {
  const a = axis.clone().normalize()
  const helper = Math.abs(a.y) < 0.9 ? UP : new Vector3(1, 0, 0)
  const e1 = new Vector3().crossVectors(helper, a).normalize()
  const e2 = new Vector3().crossVectors(a, e1).normalize()
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return [e1.clone().multiplyScalar(c).addScaledVector(e2, s), e1.clone().multiplyScalar(-s).addScaledVector(e2, c)]
}

/** Unit direction from yaw (around +Y, 0 = +X) and elevation above the horizon (radians). */
export function dirYawElev(yaw: number, elev: number): Vector3 {
  const ce = Math.cos(elev)
  return new Vector3(Math.cos(yaw) * ce, Math.sin(elev), Math.sin(yaw) * ce)
}

// ------------------------------------------------------------------ curves (stems)

/**
 * A smooth, slightly wavy curve from `base` (leaving along `baseDir`) to `top` (arriving
 * along `topDir`). The wobble is an analytic function of t, so every LOD samples the
 * very same curve.
 */
export interface CurveSpec {
  base: Vector3
  top: Vector3
  c1: Vector3
  c2: Vector3
  s1: Vector3
  s2: Vector3
  amp1: number
  amp2: number
  f1: number
  f2: number
  ph1: number
  ph2: number
}

export function makeCurve(r: Rng, base: Vector3, baseDir: Vector3, top: Vector3, topDir: Vector3, wobble: number, stiff = 0.38): CurveSpec {
  const len = base.distanceTo(top)
  const c1 = base.clone().addScaledVector(baseDir.clone().normalize(), len * stiff)
  const c2 = top.clone().addScaledVector(topDir.clone().normalize(), -len * 0.3)
  const axis = top.clone().sub(base).normalize()
  const [s1, s2] = perpBasis(axis, r.range(0, Math.PI * 2))
  return {
    base: base.clone(),
    top: top.clone(),
    c1,
    c2,
    s1,
    s2,
    amp1: wobble * len * r.range(0.5, 1),
    amp2: wobble * len * r.range(0.3, 0.7),
    f1: r.range(1.2, 2.2),
    f2: r.range(2.5, 3.8),
    ph1: r.range(0, Math.PI * 2),
    ph2: r.range(0, Math.PI * 2),
  }
}

export function curvePoint(c: CurveSpec, t: number, out = new Vector3()): Vector3 {
  const u = 1 - t
  out
    .copy(c.base)
    .multiplyScalar(u * u * u)
    .addScaledVector(c.c1, 3 * u * u * t)
    .addScaledVector(c.c2, 3 * u * t * t)
    .addScaledVector(c.top, t * t * t)
  // wobble vanishes at both ends (base stays planted, top keeps meeting the head)
  const env = Math.sin(Math.PI * t) * Math.min(1, t * 3)
  out.addScaledVector(c.s1, c.amp1 * env * Math.sin(Math.PI * 2 * c.f1 * t + c.ph1))
  out.addScaledVector(c.s2, c.amp2 * env * Math.sin(Math.PI * 2 * c.f2 * t + c.ph2))
  return out
}

export function curveTangent(c: CurveSpec, t: number): Vector3 {
  const a = curvePoint(c, Math.max(0, t - 0.01))
  const b = curvePoint(c, Math.min(1, t + 0.01))
  return b.sub(a).normalize()
}

/** Samples `n + 1` points along the curve (optionally only the range t0..t1). */
export function sampleCurve(c: CurveSpec, n: number, t0 = 0, t1 = 1): Vector3[] {
  const pts: Vector3[] = []
  for (let i = 0; i <= n; i++) pts.push(curvePoint(c, t0 + ((t1 - t0) * i) / n))
  return pts
}

// ------------------------------------------------------------------ petals

export interface SheetOptions {
  origin: Vector3
  /** direction the sheet extends (unit) */
  dir: Vector3
  /** front-face normal before cupping (the side facing into the flower) */
  up: Vector3
  length: number
  width: number
  /** half-width factor along t (0 base … 1 tip), 0..1 */
  profile: NumFn
  /** [rows along, columns across] */
  segments: [number, number]
  /** row distribution: t = (i / rows)^tPow — > 1 packs rows toward the base */
  tPow?: number
  /** lifts the edges toward `up` (× local half width): concave front face */
  cup?: number
  /** lifts the tip toward `up` (× length, t² profile); negative = droop */
  curl?: number
  /** edges recede at the tip (× length): rounded tip */
  tipRound?: number
  /** jagged / notched tip: number of teeth and their depth (× length) */
  teeth?: number
  toothDepth?: number
  /** waviness amplitude in metres (poppy crinkle) */
  crinkle?: number
  /** sideways bend of the tip (× length) */
  skew?: number
  color: (t: number, u: number) => Color
  part?: number
  sway: NumFn
  rand: () => number
}

const _gn = new Vector3()
const _ga = new Vector3()
const _gb = new Vector3()

/** A curved single-surface petal (grid) with rounded, notched or jagged tip options. */
export function sheet(b: GeoBuilder, o: SheetOptions): void {
  const [nl, nw] = o.segments
  const dir = o.dir.clone().normalize()
  const up = o.up.clone().addScaledVector(dir, -o.up.dot(dir)).normalize()
  const side = new Vector3().crossVectors(up, dir).normalize()
  const tPow = o.tPow ?? 1
  const cup = o.cup ?? 0
  const curl = o.curl ?? 0
  const tipRound = o.tipRound ?? 0
  const teeth = o.teeth ?? 0
  const toothDepth = o.toothDepth ?? 0
  const crinkle = o.crinkle ?? 0
  const skew = o.skew ?? 0
  const ph = [o.rand() * 6.28, o.rand() * 6.28, o.rand() * 6.28, o.rand() * 6.28]
  const grid: Vector3[][] = []
  const ts: number[] = []
  for (let i = 0; i <= nl; i++) {
    const t = Math.pow(i / nl, tPow)
    ts.push(t)
    const lastW = i === nl ? 1 : i === nl - 1 && nl > 2 ? 0.35 : 0
    const row: Vector3[] = []
    for (let k = 0; k <= nw; k++) {
      const u = (k / nw) * 2 - 1
      const w = o.width * 0.5 * o.profile(t)
      let along = o.length * t
      if (tipRound > 0) along -= o.length * tipRound * u * u * t * t * t
      if (teeth > 0 && lastW > 0) {
        const f = Math.abs(Math.sin((Math.PI * teeth * (u + 1)) / 2))
        along -= o.length * toothDepth * (1 - f) * lastW
      }
      const lift = cup * u * u * w + curl * t * t * o.length
      const wave =
        crinkle *
        t *
        (Math.sin(u * 4.3 + ph[0] + t * 6.1) * Math.sin(t * 8.7 + ph[1]) * 0.7 + Math.sin(u * 9.1 + ph[2]) * Math.sin(t * 13 + ph[3]) * 0.3 * Math.abs(u))
      row.push(
        new Vector3()
          .copy(o.origin)
          .addScaledVector(dir, along)
          .addScaledVector(side, u * w + skew * t * t * o.length)
          .addScaledVector(up, lift + wave),
      )
    }
    grid.push(row)
  }
  const ids: number[][] = []
  for (let i = 0; i <= nl; i++) {
    const row: number[] = []
    for (let k = 0; k <= nw; k++) {
      const pa = grid[Math.min(nl, i + 1)][k]
      const pb = grid[Math.max(0, i - 1)][k]
      const pc = grid[i][Math.min(nw, k + 1)]
      const pd = grid[i][Math.max(0, k - 1)]
      _ga.subVectors(pa, pb)
      _gb.subVectors(pc, pd)
      _gn.crossVectors(_gb, _ga)
      if (_gn.lengthSq() < 1e-14) _gn.copy(up)
      _gn.normalize()
      if (_gn.dot(up) < 0) _gn.negate()
      // bias toward the face normal: smoother light on tiny, crinkled sheets
      _gn.addScaledVector(up, 0.35)
      const t = ts[i]
      const u = (k / nw) * 2 - 1
      row.push(b.vertex(grid[i][k], _gn, o.color(t, u), o.part ?? PART_PETAL, o.sway(t)))
    }
    ids.push(row)
  }
  // winding: dir × side = up, so the counter-clockwise face matches the vertex normals
  // (DoubleSide flips normals on back faces, a mismatch would invert the shading)
  for (let i = 0; i < nl; i++) {
    for (let k = 0; k < nw; k++) b.quad(ids[i][k], ids[i + 1][k], ids[i + 1][k + 1], ids[i][k + 1])
  }
}

// ------------------------------------------------------------------ leaves / ribbons

export interface BladeOptions {
  /** centreline points (base → tip) */
  path: Vector3[]
  /** approximate side direction of the blade */
  side: Vector3
  /** half widths (m) of the left / right edge at t */
  left: NumFn
  right: NumFn
  /** edges lift along the normal by fold × half width (V-shaped keel); needs across 3 */
  fold?: number
  across: 2 | 3
  color: (t: number, u: number) => Color
  part?: number
  sway: NumFn
}

/** A leaf / ribbon with independent left and right edges (lobed, asymmetric leaves). */
export function blade(b: GeoBuilder, o: BladeOptions): void {
  const n = o.path.length
  const rows: number[][] = []
  const tangent = new Vector3()
  const side = new Vector3()
  const normal = new Vector3()
  const p = new Vector3()
  const nv = new Vector3()
  const fold = o.fold ?? 0
  // the face normal is side × tangent (matches the winding below); flip the side once per
  // blade so that normal points skyward and the fold lifts the edges upward
  const mid = Math.floor((n - 1) / 2)
  tangent.subVectors(o.path[Math.min(n - 1, mid + 1)], o.path[mid]).normalize()
  const flip = new Vector3().crossVectors(o.side, tangent).y < 0 ? -1 : 1
  const baseSide = o.side.clone().multiplyScalar(flip)
  const left = flip > 0 ? o.left : o.right
  const right = flip > 0 ? o.right : o.left
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1)
    if (i < n - 1) tangent.subVectors(o.path[i + 1], o.path[i]).normalize()
    else tangent.subVectors(o.path[i], o.path[i - 1]).normalize()
    side.copy(baseSide).addScaledVector(tangent, -baseSide.dot(tangent)).normalize()
    normal.crossVectors(side, tangent).normalize()
    const us = o.across === 3 ? [-1, 0, 1] : [-1, 1]
    const row: number[] = []
    for (const u of us) {
      const hw = u < 0 ? left(t) : u > 0 ? right(t) : 0
      p.copy(o.path[i]).addScaledVector(side, u * hw).addScaledVector(normal, Math.abs(u) * fold * hw)
      nv.copy(normal).addScaledVector(side, -u * fold * 0.8)
      row.push(b.vertex(p, nv, o.color(t, u), o.part ?? PART_STEM, o.sway(t)))
    }
    rows.push(row)
  }
  for (let i = 0; i < n - 1; i++) {
    for (let k = 0; k < rows[i].length - 1; k++) b.quad(rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k])
  }
}

/**
 * Leaf centreline: leaves `base` along `dir`, sags under its own weight (`droop` × length,
 * t² profile) and bends sideways (`bend` × length along `sideDir`).
 */
export function leafPath(base: Vector3, dir: Vector3, length: number, droop: number, n: number, sideDir?: Vector3, bend = 0): Vector3[] {
  const d = dir.clone().normalize()
  const pts: Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const p = base.clone().addScaledVector(d, length * t)
    p.y -= droop * length * t * t
    if (sideDir && bend !== 0) p.addScaledVector(sideDir, bend * length * t * t)
    pts.push(p)
  }
  return pts
}

/** Horizontal side vector of a leaf leaving along `dir`, rolled by `roll` radians. */
export function leafSide(dir: Vector3, roll = 0): Vector3 {
  const d = dir.clone().normalize()
  let s = new Vector3().crossVectors(UP, d)
  if (s.lengthSq() < 1e-6) s = new Vector3(1, 0, 0)
  s.normalize()
  const n = new Vector3().crossVectors(d, s).normalize()
  return s.multiplyScalar(Math.cos(roll)).addScaledVector(n, Math.sin(roll))
}

// ------------------------------------------------------------------ small closed shapes

/**
 * Octahedral bead oriented along `axis` (8 triangles): floret whorls, buds, far heads.
 * `rx` equatorial radius, `ry` half height along the axis, `topK` scales the upper tip
 * (< 1 flattens the top, e.g. a cup seen from afar), `rot` turns the equator.
 */
export function bead(
  b: GeoBuilder,
  center: Vector3,
  axis: Vector3,
  rx: number,
  ry: number,
  color: Color | ((k: number) => Color),
  part: number,
  sway: number,
  rot = 0,
  topK = 1,
  squash = 1,
  sides = 4,
): void {
  const a = axis.clone().normalize()
  const [e1, e2] = perpBasis(a, rot)
  const dirs: Vector3[] = []
  const radii: number[] = []
  for (let i = 0; i < sides; i++) {
    const th = (i / sides) * Math.PI * 2
    const d = e1.clone().multiplyScalar(Math.cos(th)).addScaledVector(e2, Math.sin(th) * squash)
    radii.push(rx * d.length())
    dirs.push(d.normalize())
  }
  dirs.push(a, a.clone().negate())
  radii.push(ry * topK, ry)
  const ids: number[] = []
  const p = new Vector3()
  const n = new Vector3()
  for (let i = 0; i < sides + 2; i++) {
    p.copy(center).addScaledVector(dirs[i], radii[i])
    // ellipsoid-ish normal: direction divided by the radius along it
    n.copy(dirs[i]).multiplyScalar(1 / Math.max(radii[i], 1e-5)).normalize()
    if (i < sides) n.addScaledVector(a, 0.15).normalize()
    const c = color instanceof Color ? color : color(i === sides ? 1 : i === sides + 1 ? 0 : 0.5)
    ids.push(b.vertex(p, n, c, part, sway))
  }
  // equator 0..sides-1 (counter-clockwise around the axis), top, bottom
  const top = ids[sides]
  const bottom = ids[sides + 1]
  for (let i = 0; i < sides; i++) {
    const j = (i + 1) % sides
    b.tri(ids[i], ids[j], top)
    b.tri(ids[j], ids[i], bottom)
  }
}

/**
 * Single-triangle leaf (needle-like lavender / grass leaves): base edge across `side`,
 * tip along `dir`, sagging by `droop` × length. Normal faces the sky side.
 */
export function leafTri(b: GeoBuilder, base: Vector3, dir: Vector3, length: number, halfWidth: number, roll: number, color: Color, tipColor: Color, sway: number, tipSway: number, droop = 0.15): void {
  const d = dir.clone().normalize()
  let side = leafSide(d, roll)
  const tip = base.clone().addScaledVector(d, length)
  tip.y -= droop * length
  const along = tip.clone().sub(base).normalize()
  let n = new Vector3().crossVectors(side, along).normalize()
  if (n.y < 0) {
    side = side.negate()
    n = n.negate()
  }
  const p0 = base.clone().addScaledVector(side, -halfWidth)
  const p1 = base.clone().addScaledVector(side, halfWidth)
  // counter-clockwise seen from the normal side: p0 → p1 → tip
  const i0 = b.vertex(p0, n.clone().addScaledVector(side, -0.3), color, PART_STEM, sway)
  const i1 = b.vertex(p1, n.clone().addScaledVector(side, 0.3), color, PART_STEM, sway)
  const i2 = b.vertex(tip, n, tipColor, PART_STEM, tipSway)
  b.tri(i0, i1, i2)
}

/** Grey/neutral multiplier colour (linear) for petal parts. */
export function mul(r: number, g = r, bl = r): Color {
  return new Color(r, g, bl)
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

/**
 * Closed ovoid along `axis` (buds, seed capsules, bract cups): two pole vertices plus
 * `rings` latitude rings of `radial` vertices → radial × 2 × rings triangles.
 * `egg` > 0 moves the widest point toward the bottom. `color(t)` with t 0 bottom … 1 top.
 */
export function ovoid(
  b: GeoBuilder,
  center: Vector3,
  axis: Vector3,
  rx: number,
  ry: number,
  rings: number,
  radial: number,
  color: (t: number, ring: number) => Color,
  part: number,
  sway: number,
  rot = 0,
  egg = 0,
): void {
  const a = axis.clone().normalize()
  const [e1, e2] = perpBasis(a, rot)
  const p = new Vector3()
  const n = new Vector3()
  const d = new Vector3()
  const bottom = b.vertex(p.copy(center).addScaledVector(a, -ry), n.copy(a).negate(), color(0, -1), part, sway)
  const ids: number[][] = []
  for (let r = 1; r <= rings; r++) {
    const t = r / (rings + 1)
    const ang = -Math.PI / 2 + Math.PI * t
    const rad = Math.cos(ang) * rx * (1 + egg * (0.5 - t))
    const y = Math.sin(ang) * ry
    const ring: number[] = []
    for (let k = 0; k < radial; k++) {
      const phi = (k / radial) * Math.PI * 2
      d.copy(e1).multiplyScalar(Math.cos(phi)).addScaledVector(e2, Math.sin(phi))
      p.copy(center).addScaledVector(a, y).addScaledVector(d, rad)
      n.copy(d)
        .multiplyScalar(Math.cos(ang) / Math.max(rx, 1e-5))
        .addScaledVector(a, Math.sin(ang) / Math.max(ry, 1e-5))
      ring.push(b.vertex(p, n, color(t, r - 1), part, sway))
    }
    ids.push(ring)
  }
  const top = b.vertex(p.copy(center).addScaledVector(a, ry), a, color(1, rings), part, sway)
  // winding: ring index runs counter-clockwise around the axis → outward faces
  for (let k = 0; k < radial; k++) {
    const k1 = (k + 1) % radial
    b.tri(bottom, ids[0][k1], ids[0][k])
    for (let r = 0; r < rings - 1; r++) b.quad(ids[r][k], ids[r][k1], ids[r + 1][k1], ids[r + 1][k])
    b.tri(ids[rings - 1][k], ids[rings - 1][k1], top)
  }
}

export function smooth(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

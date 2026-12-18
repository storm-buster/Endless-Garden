import { Color, Vector3 } from 'three'
import { mulberry32 } from '../../../utils/math'
import { GeoBuilder, PART_PETAL, PART_STEM, bezier2, type NumFn, type PetalOptions } from './kit'

/**
 * Shared helpers for the buttercup / chamomile / lupine / lace builders.
 *
 * Everything here writes through GeoBuilder, so the vertex format is the one documented
 * in kit.ts. All randomness is seeded (see `Rand`) so geometry is identical every build.
 */

const _p = new Vector3()
const _q = new Vector3()
const _e1 = new Vector3()
const _e2 = new Vector3()
const _gn = new Vector3()

/** Deterministic random source (mulberry32) with a few convenience draws. */
export class Rand {
  private readonly r: () => number
  constructor(seed: number) {
    this.r = mulberry32(seed)
  }
  next(): number {
    return this.r()
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.r()
  }
  /** uniform in −k … +k */
  sym(k: number): number {
    return (this.r() * 2 - 1) * k
  }
  /** v · (1 ± k) */
  jit(v: number, k: number): number {
    return v * (1 + (this.r() * 2 - 1) * k)
  }
}

/** Fixed seed per species + LOD (FNV-1a of the name, mixed with the LOD). */
export function seedFor(name: string, lod: number): number {
  let h = 2166136261
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619)
  return (h ^ Math.imul(lod + 1, 0x9e3779b1)) >>> 0
}

/** Height of the reference plant (geometry is built at the middle of the species range). */
export function refHeightOf(height: readonly [number, number]): number {
  return (height[0] + height[1]) / 2
}

/**
 * Smooth stem-like polyline from `a` to `b`: a quadratic Bézier bowed by `bow`
 * (offset of the control point from the chord midpoint) plus optional small wobble
 * on the interior points so stems are never perfectly regular.
 */
export function curve(a: Vector3, b: Vector3, bow: Vector3, n: number, rnd?: Rand, wobble = 0): Vector3[] {
  return bez(a, a.clone().lerp(b, 0.5).add(bow), b, n, rnd, wobble)
}

/** Quadratic Bézier polyline a → (control c) → b with `n` segments and optional wobble. */
export function bez(a: Vector3, c: Vector3, b: Vector3, n: number, rnd?: Rand, wobble = 0): Vector3[] {
  const pts: Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const p = bezier2(a, c, b, i / n, new Vector3())
    if (rnd && wobble > 0 && i > 0 && i < n) {
      p.x += rnd.sym(wobble)
      p.z += rnd.sym(wobble)
    }
    pts.push(p)
  }
  return pts
}

/**
 * Branch path that leaves `from` at an acute angle and arrives at `to` heading mostly
 * upward (flower stalks). `lean` (0..1) tilts the arrival direction outward.
 */
export function branch(from: Vector3, to: Vector3, n: number, lean = 0.2, rnd?: Rand, wobble = 0): Vector3[] {
  const c = new Vector3(
    from.x + (to.x - from.x) * (1 - lean),
    from.y + (to.y - from.y) * 0.45,
    from.z + (to.z - from.z) * (1 - lean),
  )
  return bez(from, c, to, n, rnd, wobble)
}

/**
 * Dome / disc (flower centres, floret clusters) with an explicit sway weight. `jag`
 * randomises the rim radius (0 = round) so clusters read as many small florets.
 */
export function domeB(
  b: GeoBuilder,
  center: Vector3,
  normal: Vector3,
  radius: number,
  segments: number,
  color: Color | ((rr: number) => Color),
  part: number,
  dome: number,
  rings: number,
  sway: number,
  jag = 0,
  rnd?: Rand,
): void {
  const nrm = normal.clone().normalize()
  const { x: s1, z: s2 } = perp(nrm)
  const col = (rr: number) => (color instanceof Color ? color : color(rr))
  const top = b.vertex(_p.copy(center).addScaledVector(nrm, dome), nrm, col(0), part, sway)
  const rim: number[] = []
  for (let k = 0; k < segments; k++) rim.push(1 - (jag > 0 && rnd ? rnd.next() * jag : 0))
  let prev: number[] = []
  const radial = new Vector3()
  const nn = new Vector3()
  for (let r = 1; r <= rings; r++) {
    const rr = r / rings
    const ring: number[] = []
    for (let k = 0; k < segments; k++) {
      const a = (k / segments) * Math.PI * 2
      radial.copy(s1).multiplyScalar(Math.cos(a)).addScaledVector(s2, Math.sin(a))
      const rad = radius * rr * (r === rings ? rim[k] : 1 - (1 - rim[k]) * 0.5 * rr)
      const h = dome * (1 - rr * rr)
      _q.copy(center).addScaledVector(radial, rad).addScaledVector(nrm, h)
      nn.copy(nrm).addScaledVector(radial, dome > 0 ? (2 * dome * rr) / Math.max(radius, 1e-5) : 0)
      ring.push(b.vertex(_q, nn, col(rr), part, sway))
    }
    for (let k = 0; k < segments; k++) {
      const k1 = (k + 1) % segments
      if (r === 1) b.tri(top, ring[k], ring[k1])
      else b.quad(prev[k], ring[k], ring[k1], prev[k1])
    }
    prev = ring
  }
}

/** Point at parameter t (0..1, by index) along a polyline, linearly interpolated. */
export function pointAt(path: Vector3[], t: number, out = new Vector3()): Vector3 {
  const f = Math.min(path.length - 1.0001, Math.max(0, t * (path.length - 1)))
  const i = Math.floor(f)
  return out.copy(path[i]).lerp(path[i + 1], f - i)
}

/** Unit direction of the last segment of a polyline. */
export function endDir(path: Vector3[]): Vector3 {
  const n = path.length
  return new Vector3().subVectors(path[n - 1], path[n - 2]).normalize()
}

/** Two unit vectors perpendicular to `axis` (and to each other). */
export function perp(axis: Vector3): { x: Vector3; z: Vector3 } {
  const a = axis.clone().normalize()
  const hint = Math.abs(a.y) < 0.95 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0)
  const x = new Vector3().crossVectors(hint, a).normalize()
  const z = new Vector3().crossVectors(a, x).normalize()
  return { x, z }
}

/** Unit vector from yaw (around +Y, radians) and elevation (radians above the horizon). */
export function dirYawPitch(yaw: number, pitch: number): Vector3 {
  const c = Math.cos(pitch)
  return new Vector3(Math.cos(yaw) * c, Math.sin(pitch), Math.sin(yaw) * c)
}

/** Emits a triangle with its winding matched to a reference normal (double-sided shading). */
function triFacing(b: GeoBuilder, ia: number, ib: number, ic: number, pa: Vector3, pb: Vector3, pc: Vector3, ref: Vector3): void {
  _e1.subVectors(pb, pa)
  _e2.subVectors(pc, pa)
  _gn.crossVectors(_e1, _e2)
  if (_gn.dot(ref) >= 0) b.tri(ia, ib, ic)
  else b.tri(ia, ic, ib)
}

/**
 * Curved petal surface — same parameters and shape as kit.petal(), but the triangle
 * winding matches the vertex normals. (kit.petal() winds its quads against the normal it
 * writes, so with a double-sided material the shading normal points away from the
 * viewer on both faces.)
 */
export function petalB(b: GeoBuilder, o: PetalOptions): void {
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
  const ph0 = rand() * 6.28
  const ph1 = rand() * 6.28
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
      const wave = crinkle * Math.sin(u * 5 + ph0 + t * 7) * Math.sin(t * 9 + ph1) * t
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
  const ids: number[][] = []
  const nrm = new Vector3()
  for (let i = 0; i <= nl; i++) {
    const row: number[] = []
    for (let k = 0; k <= nw; k++) {
      _e1.subVectors(grid[Math.min(nl, i + 1)][k], grid[Math.max(0, i - 1)][k])
      _e2.subVectors(grid[i][Math.min(nw, k + 1)], grid[i][Math.max(0, k - 1)])
      nrm.crossVectors(_e2, _e1)
      if (nrm.lengthSq() < 1e-14) nrm.copy(up)
      if (nrm.dot(up) < 0) nrm.negate()
      const t = i / nl
      const u = (k / nw) * 2 - 1
      const c = o.color instanceof Color ? o.color : o.color(t, u)
      const sw = o.sway === undefined ? 0.6 * t : typeof o.sway === 'number' ? o.sway : o.sway(t)
      row.push(b.vertex(grid[i][k], nrm, c, o.part ?? PART_PETAL, sw))
    }
    ids.push(row)
  }
  for (let i = 0; i < nl; i++) {
    for (let k = 0; k < nw; k++) {
      // winding (i,k) → (i+1,k) → (i+1,k+1) faces +up
      b.quad(ids[i][k], ids[i + 1][k], ids[i + 1][k + 1], ids[i][k + 1])
    }
  }
}

export interface PolyLeafOptions {
  /** outline coordinate (0, 0) maps here */
  origin: Vector3
  /** outline x axis (unit) */
  dir: Vector3
  /** blade face normal hint (orthogonalised against dir) */
  normal: Vector3
  /** metres per outline x unit */
  length: number
  /** metres per outline y unit */
  width: number
  /** outline points (x, y), ordered around the blade */
  outline: ReadonlyArray<readonly [number, number]>
  /** fan centre in outline coordinates (must see the whole outline) */
  hub?: readonly [number, number]
  /** connect the last outline point back to the first */
  closed?: boolean
  /** surface offset along the normal (metres) at outline coordinates */
  lift?: (x: number, y: number) => number
  color: Color | ((x: number, y: number) => Color)
  part?: number
  sway?: (x: number, y: number) => number
}

/**
 * Flat-ish polygon blade triangulated as a fan around `hub` (cheap leaves, leaflets,
 * lobed outlines). Normals come from the lifted surface, winding matches them.
 */
export function polyLeaf(b: GeoBuilder, o: PolyLeafOptions): void {
  const dir = o.dir.clone().normalize()
  const n = o.normal.clone().addScaledVector(dir, -o.normal.dot(dir)).normalize()
  const side = new Vector3().crossVectors(n, dir).normalize()
  const lift = o.lift
  const at = (x: number, y: number, out: Vector3) =>
    out
      .copy(o.origin)
      .addScaledVector(dir, x * o.length)
      .addScaledVector(side, y * o.width)
      .addScaledVector(n, lift ? lift(x, y) : 0)
  const eps = 0.02
  const normalAt = (x: number, y: number, out: Vector3) => {
    at(x + eps, y, _p)
    at(x - eps, y, _q)
    _e1.subVectors(_p, _q)
    at(x, y + eps, _p)
    at(x, y - eps, _q)
    _e2.subVectors(_p, _q)
    out.crossVectors(_e2, _e1)
    if (out.lengthSq() < 1e-16) out.copy(n)
    if (out.dot(n) < 0) out.negate()
    return out.normalize()
  }
  const colorAt = (x: number, y: number) => (o.color instanceof Color ? o.color : o.color(x, y))
  const swayAt = (x: number, y: number) => (o.sway ? o.sway(x, y) : 0.3 * x)
  const part = o.part ?? PART_STEM
  const [hx, hy] = o.hub ?? [0.4, 0]
  const hubP = at(hx, hy, new Vector3())
  const tmpN = new Vector3()
  const hub = b.vertex(hubP, normalAt(hx, hy, tmpN), colorAt(hx, hy), part, swayAt(hx, hy))
  const pts: Vector3[] = []
  const ids: number[] = []
  for (const [x, y] of o.outline) {
    const p = at(x, y, new Vector3())
    pts.push(p)
    ids.push(b.vertex(p, normalAt(x, y, tmpN), colorAt(x, y), part, swayAt(x, y)))
  }
  const m = pts.length
  const last = o.closed ? m : m - 1
  for (let i = 0; i < last; i++) {
    const j = (i + 1) % m
    triFacing(b, hub, ids[i], ids[j], hubP, pts[i], pts[j], n)
  }
}

const TET: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 1],
  [1, -1, -1],
  [-1, 1, -1],
  [-1, -1, 1],
]
const TET_F: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2],
  [0, 3, 1],
  [0, 2, 3],
  [1, 3, 2],
]

/**
 * Tetrahedral "bead" (4 triangles) — the cheapest closed shape for anthers, florets and
 * buds. `axis` stretches it along a direction (elongated buds / keels), `spin` rotates it.
 */
export function tetra(
  b: GeoBuilder,
  center: Vector3,
  radius: number,
  color: Color,
  part: number,
  sway: number,
  axis?: Vector3,
  stretch = 1,
  spin = 0,
): void {
  const ax = axis ? axis.clone().normalize() : null
  const cs = Math.cos(spin)
  const sn = Math.sin(spin)
  const ids = TET.map(([x0, y0, z0]) => {
    const x = x0 * cs - z0 * sn
    const z = x0 * sn + z0 * cs
    const d = new Vector3(x, y0, z).normalize()
    const p = d.clone()
    const nn = d.clone()
    if (ax && stretch !== 1) {
      const along = p.dot(ax)
      p.addScaledVector(ax, along * (stretch - 1))
      nn.addScaledVector(ax, -nn.dot(ax) * (1 - 1 / stretch)).normalize()
    }
    p.multiplyScalar(radius).add(center)
    return b.vertex(p, nn, color, part, sway)
  })
  for (const [i, j, k] of TET_F) b.tri(ids[i], ids[j], ids[k])
}

/** Linear ramp helper for sway functions: a at t = 0 … b at t = 1. */
export function ramp(a: number, b: number): NumFn {
  return (t: number) => a + (b - a) * t
}

/**
 * Single-triangle thread (fine dissected foliage, bracts, hairs): base centred on `base`,
 * `halfWidth` across `side`, apex at base + dir · length.
 */
export function needle(
  b: GeoBuilder,
  base: Vector3,
  dir: Vector3,
  length: number,
  halfWidth: number,
  side: Vector3,
  color: Color,
  sway0: number,
  sway1: number,
  part = PART_STEM,
): void {
  const d = dir.clone().normalize()
  const s = side.clone().addScaledVector(d, -side.dot(d)).normalize()
  const n = new Vector3().crossVectors(s, d).normalize()
  const pa = base.clone().addScaledVector(s, -halfWidth)
  const pb = base.clone().addScaledVector(s, halfWidth)
  const pc = base.clone().addScaledVector(d, length)
  const ia = b.vertex(pa, n, color, part, sway0)
  const ib = b.vertex(pb, n, color, part, sway0)
  const ic = b.vertex(pc, n, color, part, sway1)
  triFacing(b, ia, ib, ic, pa, pb, pc, n)
}

/** Darker-at-the-base colour gradient for green parts (returns a ColorFn over t). */
export function shade(base: Color, dark: number, light = 1): (t: number) => Color {
  return (t: number) => base.clone().multiplyScalar(dark + (light - dark) * t)
}

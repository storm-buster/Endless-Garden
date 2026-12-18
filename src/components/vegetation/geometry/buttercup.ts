import { Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { TAU, lerp } from '../../../utils/math'
import { GeoBuilder, PART_CENTRE, PART_PETAL, PART_STEM, blob, lin, strip, tube } from './kit'
import { Rand, branch, curve, domeB, endDir, perp, petalB, pointAt, polyLeaf, refHeightOf, seedFor, shade, tetra } from './partsB'

/**
 * Meadow buttercup (Ranunculus acris), 0.2–0.4 m.
 *
 * LOD0: thin branching stem carrying three open flowers and a bud. Each flower is a
 *       shallow glossy bowl of five rounded, strongly cupped petals around a green
 *       carpel boss ringed by golden stamens, with small spreading sepals. Three basal
 *       leaves on petioles, deeply cut into three toothed lobes, plus a narrow-lobed
 *       stem leaf at the first fork.
 * LOD1: same layout, three flowers with 4-triangle petals, two simplified leaves.
 * LOD2: stem line + two flattened yellow heads (the plant's colour mass).
 */
const SP = SPECIES[SPECIES_INDEX.buttercup]
const H = refHeightOf(SP.height)

const STEM = lin(SP.stem)
const LEAF = lin(SP.leaf)
const STAMEN = lin(SP.centre)
const CARPEL = lin('#a3a83c')
const SEPAL = lin('#8d9a46')
const PET_BASE = lin('#c3cf86')
const PET_TIP = lin('#ffffff')
const HEAD_SWAY = 0.5

interface Bloom {
  /** stalk from its branch point to the receptacle */
  path: Vector3[]
  /** sway weight at the branch point */
  sway0: number
  /** petal length (m) */
  size: number
  /** petal elevation above the flower plane (bowl depth, radians) */
  elev: number
  bud: boolean
}

interface BasalLeaf {
  yaw: number
  petiole: Vector3[]
  radius: number
  tilt: number
  seed: number
}

interface Layout {
  stem: Vector3[]
  blooms: Bloom[]
  leaves: BasalLeaf[]
  nodeT: number
}

const stemSway = (t: number) => HEAD_SWAY * t ** 1.5

/** Plant layout shared by every LOD (so LOD switches do not pop). */
function layout(): Layout {
  const r = new Rand(seedFor('buttercup-layout', 0))
  const top = new Vector3(r.sym(0.012), H * 0.99, r.sym(0.012))
  const stem = curve(new Vector3(0, 0, 0), top, new Vector3(r.sym(0.012), 0, r.sym(0.012)), 7, r, 0.0012)
  const blooms: Bloom[] = [{ path: stem, sway0: 0, size: 0.0128, elev: 0.5, bud: false }]
  const yaw0 = r.next() * TAU
  const fork = (t: number, yaw: number, horiz: number, y: number, size: number, elev: number, bud: boolean) => {
    const from = pointAt(stem, t)
    const to = new Vector3(from.x + Math.cos(yaw) * horiz, y, from.z + Math.sin(yaw) * horiz)
    blooms.push({ path: branch(from, to, 4, 0.22, r, 0.001), sway0: stemSway(t), size, elev, bud })
  }
  const nodeT = 0.42 + r.sym(0.03)
  fork(nodeT, yaw0, 0.062 + r.sym(0.008), H * 0.84, 0.0118, 0.46, false)
  fork(0.6 + r.sym(0.03), yaw0 + 2.4 + r.sym(0.3), 0.05 + r.sym(0.008), H * 0.9, 0.0108, 0.62, false)
  fork(0.62 + r.sym(0.03), yaw0 + 4.1 + r.sym(0.3), 0.032, H * 0.78, 0.005, 0, true)
  const leaves: BasalLeaf[] = []
  const lyaw = r.next() * TAU
  for (let i = 0; i < 3; i++) {
    const yaw = lyaw + i * 2.09 + r.sym(0.35)
    const reach = 0.05 + r.next() * 0.022
    const y = 0.045 + r.next() * 0.03
    const d = new Vector3(Math.cos(yaw), 0, Math.sin(yaw))
    const a = d.clone().multiplyScalar(0.003)
    const end = d.clone().multiplyScalar(reach).setY(y)
    const c = d.clone().multiplyScalar(reach * 0.25).setY(y * 1.05)
    const petiole: Vector3[] = []
    for (let k = 0; k <= 3; k++) {
      const t = k / 3
      const u = 1 - t
      petiole.push(a.clone().multiplyScalar(u * u).addScaledVector(c, 2 * u * t).addScaledVector(end, t * t))
    }
    leaves.push({ yaw, petiole, radius: 0.03 + r.next() * 0.01, tilt: 0.12 + r.next() * 0.25, seed: (r.next() * 1e9) >>> 0 })
  }
  return { stem, blooms, leaves, nodeT }
}

/** Broad obovate petal: narrow claw, widest past the middle, rounded tip. */
function petalProfile(t: number): number {
  const rise = 0.3 + 0.7 * Math.sin((Math.PI / 2) * Math.min(1, t / 0.6))
  const tip = t > 0.6 ? Math.sqrt(Math.max(0, 1 - ((t - 0.6) / 0.4) ** 2 * 0.72)) : 1
  return rise * tip
}

/** Petal colour multiplier: greenish nectary at the base, full tint from a third out. */
function petalColor(t: number, u = 0) {
  const k = Math.min(1, t / 0.38)
  const s = k * k * (3 - 2 * k)
  return PET_BASE.clone()
    .lerp(PET_TIP, s)
    .multiplyScalar((0.74 + 0.26 * s) * (1 - 0.07 * u * u))
}

/** Palmate outline cut into three toothed lobes (polar, petiole at the origin). */
function leafOutline(seed: number, n: number, teeth: boolean): Array<[number, number]> {
  const r = new Rand(seed)
  const lobes = [-1.2 + r.sym(0.1), r.sym(0.08), 1.2 + r.sym(0.1)]
  const sizes = [0.8 + r.sym(0.08), 1, 0.8 + r.sym(0.08)]
  const ph = r.next() * 6
  const pts: Array<[number, number]> = []
  for (let i = 0; i <= n; i++) {
    const th = -2.5 + (5 * i) / n
    let l = 0
    for (let j = 0; j < 3; j++) {
      const d = (th - lobes[j]) / 0.42
      l = Math.max(l, sizes[j] * Math.exp(-d * d))
    }
    const tooth = teeth && l > 0.3 ? 0.84 + 0.16 * Math.cos(th * 14 + ph) : 1
    const rad = (0.15 + 0.85 * l) * tooth
    pts.push([Math.cos(th) * rad, Math.sin(th) * rad])
  }
  return pts
}

const LOD1_OUTLINE: Array<[number, number]> = (
  [
    [-2.3, 0.2],
    [-1.2, 0.82],
    [-0.62, 0.3],
    [0, 1],
    [0.62, 0.3],
    [1.2, 0.82],
    [2.3, 0.2],
  ] as const
).map(([th, rr]) => [Math.cos(th) * rr, Math.sin(th) * rr])

function buildBloom(b: GeoBuilder, d: Rand, bl: Bloom, lod: 0 | 1): void {
  const pos = bl.path[bl.path.length - 1]
  const axis = endDir(bl.path)
  const { x: X, z: Z } = perp(axis)
  if (bl.bud) {
    if (lod === 1) return
    // closed bud: yellow-green sphere held in its sepals
    blob(b, pos.clone().addScaledVector(axis, bl.size * 0.8), bl.size, lin('#c4cf8a'), PART_PETAL, 1, new Vector3(0.92, 1.12, 0.92), HEAD_SWAY)
    for (let i = 0; i < 3; i++) {
      const a = d.next() * TAU
      const radial = X.clone().multiplyScalar(Math.cos(a)).addScaledVector(Z, Math.sin(a))
      const p0 = pos.clone()
      const p1 = pos.clone().addScaledVector(radial, bl.size * 0.85).addScaledVector(axis, bl.size * 0.7)
      const p2 = pos.clone().addScaledVector(radial, bl.size * 0.7).addScaledVector(axis, bl.size * 1.5)
      strip(b, { path: [p0, p1, p2], halfWidth: [0.0012, 0.0016, 0.0003], side: new Vector3().crossVectors(axis, radial), color: SEPAL, across: 2, sway: HEAD_SWAY })
    }
    return
  }
  const rot0 = d.next() * TAU
  for (let i = 0; i < 5; i++) {
    const a = rot0 + (i / 5) * TAU + d.sym(0.14)
    const radial = X.clone().multiplyScalar(Math.cos(a)).addScaledVector(Z, Math.sin(a))
    const el = bl.elev + d.sym(0.09) + (i % 2) * 0.05
    const dir = radial.clone().multiplyScalar(Math.cos(el)).addScaledVector(axis, Math.sin(el))
    const len = bl.size * d.jit(1, 0.08)
    petalB(b, {
      origin: pos.clone().addScaledVector(radial, 0.0011).addScaledVector(axis, 0.0005),
      dir,
      up: axis,
      length: len,
      width: len * 1.12,
      profile: petalProfile,
      cup: lod === 0 ? 0.95 : 0.55,
      curl: 0.17,
      segments: lod === 0 ? [4, 3] : [1, 2],
      color: petalColor,
      sway: (t) => HEAD_SWAY + 0.08 * t,
      rand: () => d.next(),
    })
    if (lod === 0) {
      // spreading sepal between two petals
      const sa = a + TAU / 10
      const sr = X.clone().multiplyScalar(Math.cos(sa)).addScaledVector(Z, Math.sin(sa))
      const sd = sr.clone().multiplyScalar(Math.cos(-0.2)).addScaledVector(axis, Math.sin(-0.2))
      const l = bl.size * 0.55
      const p0 = pos.clone().addScaledVector(axis, -0.0008)
      const p1 = p0.clone().addScaledVector(sd, l * 0.5)
      const p2 = p0.clone().addScaledVector(sd, l).addScaledVector(axis, -l * 0.25)
      strip(b, { path: [p0, p1, p2], halfWidth: [0.001, 0.0017, 0.0004], side: new Vector3().crossVectors(axis, sr), color: SEPAL, across: 2, sway: HEAD_SWAY })
    }
  }
  if (lod === 0) {
    // golden stamens ringing a green carpel boss
    const n = 10
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + d.sym(0.25)
      const rr = 0.0025 + d.sym(0.0004)
      const p = pos
        .clone()
        .addScaledVector(X, Math.cos(a) * rr)
        .addScaledVector(Z, Math.sin(a) * rr)
        .addScaledVector(axis, 0.0017 + d.sym(0.0004))
      tetra(b, p, 0.00085, STAMEN, PART_CENTRE, HEAD_SWAY, axis, 1.3, d.next() * TAU)
    }
    domeB(b, pos.clone().addScaledVector(axis, 0.0009), axis, 0.0019, 6, CARPEL, PART_CENTRE, 0.0017, 1, HEAD_SWAY)
  } else {
    domeB(b, pos.clone().addScaledVector(axis, 0.001), axis, 0.0032, 4, STAMEN, PART_CENTRE, 0.0016, 1, HEAD_SWAY)
  }
}

export function buildButtercup(lod: 0 | 1 | 2): BufferGeometry {
  const L = layout()
  const b = new GeoBuilder()
  const d = new Rand(seedFor('buttercup', lod))
  if (lod === 2) {
    const top = L.stem[L.stem.length - 1]
    tube(b, [L.stem[0], top], 0.0018, 3, STEM, PART_STEM, (t) => HEAD_SWAY * t)
    blob(b, top.clone().add(new Vector3(0, 0.006, 0)), 0.03, lin('#f4f1e4'), PART_PETAL, 0, new Vector3(1, 0.62, 1), HEAD_SWAY)
    const side = L.blooms[1].path[L.blooms[1].path.length - 1]
    blob(b, side.clone().add(new Vector3(0, 0.004, 0)), 0.024, lin('#ece8d8'), PART_PETAL, 0, new Vector3(1, 0.62, 1), HEAD_SWAY)
    return b.build(H)
  }
  // stems
  const stemPath = lod === 0 ? L.stem : [L.stem[0], L.stem[3], L.stem[5], L.stem[7]]
  tube(b, stemPath, (t) => lerp(0.0017, 0.001, t), 3, shade(STEM, 0.72, 1.05), PART_STEM, stemSway)
  L.blooms.forEach((bl, i) => {
    if (lod === 1 && bl.bud) return
    const path = lod === 0 ? bl.path : [bl.path[0], bl.path[2], bl.path[4]]
    // the terminal flower sits on the main stem itself
    if (i > 0) tube(b, path, (t) => lerp(0.001, 0.0008, t), 3, STEM, PART_STEM, (t) => lerp(bl.sway0, HEAD_SWAY, t))
    buildBloom(b, d, bl, lod)
  })
  // basal leaves
  const leaves = lod === 0 ? L.leaves : L.leaves.slice(0, 2)
  for (const lf of leaves) {
    const pet = lod === 0 ? lf.petiole : [lf.petiole[0], lf.petiole[3]]
    tube(b, pet, 0.0009, 3, shade(LEAF, 0.7, 1), PART_STEM, (t) => 0.04 + 0.14 * t)
    const o = lf.petiole[lf.petiole.length - 1]
    const dirH = new Vector3(Math.cos(lf.yaw), 0, Math.sin(lf.yaw))
    const normal = new Vector3(0, Math.cos(lf.tilt), 0).addScaledVector(dirH, Math.sin(lf.tilt))
    polyLeaf(b, {
      origin: o,
      dir: dirH,
      normal,
      length: lf.radius,
      width: lf.radius,
      outline: lod === 0 ? leafOutline(lf.seed, 28, true) : LOD1_OUTLINE,
      hub: [0, 0],
      lift: (x, y) => {
        const rr = x * x + y * y
        return (0.12 * Math.sqrt(rr) - 0.36 * rr + 0.05 * Math.sin(Math.atan2(y, x) * 3)) * lf.radius
      },
      color: (x, y) => LEAF.clone().multiplyScalar(0.78 + 0.3 * Math.min(1, Math.hypot(x, y))),
      part: PART_STEM,
      sway: (x, y) => 0.18 + 0.22 * Math.min(1, Math.hypot(x, y)),
    })
  }
  if (lod === 0) {
    // stem leaf at the first fork: three narrow lobes
    const node = pointAt(L.stem, L.nodeT)
    const yaw = d.next() * TAU
    for (let i = 0; i < 3; i++) {
      const a = yaw + (i - 1) * 0.55 + d.sym(0.1)
      const out = new Vector3(Math.cos(a), 0.55 + d.sym(0.15), Math.sin(a)).normalize()
      const l = 0.02 + d.next() * 0.008
      const p1 = node.clone().addScaledVector(out, l * 0.5)
      const p2 = node.clone().addScaledVector(out, l).add(new Vector3(0, -0.003, 0))
      strip(b, {
        path: [node.clone(), p1, p2],
        halfWidth: [0.0008, 0.0016, 0.0003],
        side: new Vector3(-Math.sin(a), 0, Math.cos(a)),
        color: LEAF,
        across: 2,
        sway: (t) => stemSway(L.nodeT) + 0.15 * t,
      })
    }
  }
  return b.build(H)
}

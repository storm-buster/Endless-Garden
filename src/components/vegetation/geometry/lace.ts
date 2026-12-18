import { Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { TAU, lerp } from '../../../utils/math'
import { GeoBuilder, PART_CENTRE, PART_PETAL, PART_STEM, bezier2, blob, lin, strip, tube } from './kit'
import { Rand, curve, domeB, endDir, needle, polyLeaf, pointAt, refHeightOf, seedFor, shade, tetra } from './partsB'

/**
 * Queen Anne's lace (Daucus carota), 0.5–0.9 m.
 *
 * LOD0: very thin tall stem ending in a flat-topped compound umbel: 22 hair-thin rays
 *       from one point (inner rays short and steep, outer rays long and spreading), each
 *       carrying an umbellet — a ragged little dome of minute white florets with a few
 *       florets standing proud — so together they form a lacy, gappy disc. A single dark
 *       purple floret sits in the centre; thread-like bracts spread beneath. Three
 *       finely divided fern-like leaves low on the stem plus a small stem leaf.
 * LOD1: twelve umbellets on straight rays, two simplified fern leaves.
 * LOD2: stem line + flat white lens.
 */
const SP = SPECIES[SPECIES_INDEX.lace]
const H = refHeightOf(SP.height)

const STEM = lin(SP.stem)
const LEAF = lin(SP.leaf)
const RAY = lin('#8fa36a')
const PURPLE = lin(SP.centre)
const FLORET = lin('#ffffff')
const FLORET_IN = lin('#e3e6cf')
const GOLDEN = 2.39996323

const UMBEL_R = 0.046
const RAY_SWAY = 0.36
const UMBEL_SWAY = 0.44

interface Umbellet {
  /** position in the umbel plane relative to the umbel centre */
  at: Vector3
  size: number
  seed: number
}

interface FernLeaf {
  path: Vector3[]
  yaw: number
  sway0: number
  pinnae: number
  size: number
}

interface Layout {
  stem: Vector3[]
  centre: Vector3
  umbellets: Umbellet[]
  leaves: FernLeaf[]
}

const stemSway = (t: number) => RAY_SWAY * t ** 1.5

function layout(): Layout {
  const r = new Rand(seedFor('lace-layout', 0))
  const centre = new Vector3(r.sym(0.02), H * 0.955, r.sym(0.02))
  const stem = curve(new Vector3(0, 0, 0), centre, new Vector3(r.sym(0.025), 0, r.sym(0.025)), 9, r, 0.0018)
  const umbellets: Umbellet[] = []
  const N = 22
  const rot = r.next() * TAU
  for (let i = 0; i < N; i++) {
    const f = (i + 0.6) / N
    const rho = UMBEL_R * Math.sqrt(f) * r.jit(1, 0.06)
    const a = rot + i * GOLDEN + r.sym(0.12)
    // flat top, very slightly domed in the middle and dipping at the rim
    const y = H * 0.045 + 0.004 * (1 - f) - 0.003 * f * f + r.sym(0.0015)
    umbellets.push({ at: new Vector3(Math.cos(a) * rho, y, Math.sin(a) * rho), size: lerp(0.0044, 0.0056, f) * r.jit(1, 0.12), seed: (r.next() * 1e9) >>> 0 })
  }
  const leaves: FernLeaf[] = []
  const yaw0 = r.next() * TAU
  for (let i = 0; i < 4; i++) {
    const cauline = i === 3
    const t = cauline ? 0.34 + r.sym(0.04) : 0.01 + i * 0.03
    const base = pointAt(stem, t)
    const yaw = yaw0 + i * 2.3 + r.sym(0.4)
    const dir = new Vector3(Math.cos(yaw), 0, Math.sin(yaw))
    const len = cauline ? 0.07 + r.next() * 0.02 : 0.13 + r.next() * 0.05
    const rise = cauline ? 0.06 : 0.1 + r.next() * 0.08
    const end = base.clone().addScaledVector(dir, len * 0.92).add(new Vector3(0, rise * 0.4, 0))
    const ctrl = base.clone().addScaledVector(dir, len * 0.4).add(new Vector3(0, rise, 0))
    const path: Vector3[] = []
    for (let k = 0; k <= 4; k++) path.push(bezier2(base, ctrl, end, k / 4, new Vector3()))
    leaves.push({ path, yaw, sway0: stemSway(t), pinnae: cauline ? 2 : 4, size: cauline ? 0.022 : 0.032 + r.next() * 0.008 })
  }
  return { stem, centre, umbellets, leaves }
}

/** Ragged polygon outline for fern pinnae: lobed, pointing along +x. */
function pinnaOutline(r: Rand, lobes: number): Array<[number, number]> {
  const pts: Array<[number, number]> = [[0, -0.12]]
  for (let i = 0; i < lobes; i++) {
    const x = (i + 0.7) / (lobes + 0.4)
    const w = 0.85 * (1 - x * 0.75) * r.jit(1, 0.15)
    pts.push([x - 0.08, -w], [x + 0.06, -w * 0.35])
  }
  pts.push([1, 0])
  for (let i = lobes - 1; i >= 0; i--) {
    const x = (i + 0.7) / (lobes + 0.4)
    const w = 0.85 * (1 - x * 0.75) * r.jit(1, 0.15)
    pts.push([x + 0.06, w * 0.35], [x - 0.08, w])
  }
  pts.push([0, 0.12])
  return pts
}

function buildFern(b: GeoBuilder, d: Rand, lf: FernLeaf, lod: 0 | 1): void {
  const side = new Vector3(-Math.sin(lf.yaw), 0, Math.cos(lf.yaw))
  const tip = lf.sway0 + 0.3
  const path = lod === 0 ? lf.path : [lf.path[0], lf.path[2], lf.path[4]]
  strip(b, { path, halfWidth: (t) => lerp(0.0011, 0.0004, t), side, color: shade(LEAF, 0.75, 1), across: 2, sway: (t) => lerp(lf.sway0, tip, t) })
  const n = lod === 0 ? lf.pinnae : 3
  for (let i = 0; i < n; i++) {
    const t = 0.3 + (0.62 * i) / Math.max(1, n - 1)
    const base = pointAt(lf.path, t)
    const along = pointAt(lf.path, Math.min(1, t + 0.05)).sub(pointAt(lf.path, Math.max(0, t - 0.05))).normalize()
    const sz = lf.size * (1.15 - 0.6 * t)
    const sw = lerp(lf.sway0, tip, t)
    for (const s of [-1, 1]) {
      const dir = along.clone().multiplyScalar(0.6).addScaledVector(side, s).add(new Vector3(0, 0.12 + d.sym(0.12), 0)).normalize()
      if (lod === 1) {
        needle(b, base, dir, sz, sz * 0.22, along, LEAF, sw, sw + 0.12)
        continue
      }
      polyLeaf(b, {
        origin: base,
        dir,
        normal: new Vector3(0, 1, 0),
        length: sz,
        width: sz * 0.42,
        outline: pinnaOutline(d, 2),
        hub: [0.05, 0],
        lift: (x) => -0.22 * x * x * sz,
        color: (x) => LEAF.clone().multiplyScalar(0.78 + 0.32 * x),
        part: PART_STEM,
        sway: (x) => sw + 0.12 * x,
      })
    }
  }
  // terminal pinna
  if (lod === 0) {
    const tipDir = endDir(lf.path)
    polyLeaf(b, {
      origin: lf.path[lf.path.length - 1],
      dir: tipDir,
      normal: new Vector3(0, 1, 0),
      length: lf.size * 0.6,
      width: lf.size * 0.2,
      outline: pinnaOutline(d, 2),
      hub: [0.05, 0],
      color: LEAF,
      part: PART_STEM,
      sway: (x) => tip + 0.1 * x,
    })
  }
}

function buildUmbel(b: GeoBuilder, d: Rand, L: Layout, lod: 0 | 1): void {
  const C = L.centre
  const up = new Vector3(0, 1, 0)
  const list = lod === 0 ? L.umbellets : L.umbellets.filter((_, i) => i % 2 === 1 || i > 17).slice(0, 12)
  for (const u of list) {
    const end = C.clone().add(u.at)
    const rho = Math.hypot(u.at.x, u.at.z)
    const outward = new Vector3(u.at.x, 0, u.at.z).normalize()
    const side = new Vector3(-outward.z, 0, outward.x)
    if (lod === 0) {
      // ray: leaves the centre steeply, bends outward, arrives nearly level
      const ctrl = C.clone().addScaledVector(outward, rho * 0.35).add(new Vector3(0, u.at.y * 0.95, 0))
      const path = [0, 0.5, 1].map((t) => bezier2(C, ctrl, end, t, new Vector3()))
      strip(b, { path, halfWidth: [0.00042, 0.00034, 0.00028], side, color: RAY, across: 2, sway: (t) => lerp(RAY_SWAY, UMBEL_SWAY, t) })
      const r = new Rand(u.seed)
      domeB(b, end, up.clone().addScaledVector(outward, 0.25 * (rho / UMBEL_R)), u.size, 7, (rr) => FLORET_IN.clone().lerp(FLORET, rr), PART_PETAL, u.size * 0.42, 1, UMBEL_SWAY, 0.4, r)
      for (let k = 0; k < 2; k++) {
        const a = r.next() * TAU
        const rr = u.size * r.range(0.35, 0.9)
        const p = end.clone().add(new Vector3(Math.cos(a) * rr, u.size * r.range(0.2, 0.45), Math.sin(a) * rr))
        tetra(b, p, u.size * 0.28, FLORET, PART_PETAL, UMBEL_SWAY, up, 0.8, r.next() * TAU)
      }
    } else {
      strip(b, { path: [C.clone(), end], halfWidth: [0.0006, 0.0005], side, color: RAY, across: 2, sway: (t) => lerp(RAY_SWAY, UMBEL_SWAY, t) })
      domeB(b, end, up, u.size * 1.35, 5, FLORET, PART_PETAL, u.size * 0.7, 1, UMBEL_SWAY)
    }
  }
  if (lod === 1) return
  // the single dark purple floret in the middle
  blob(b, C.clone().add(new Vector3(0, H * 0.045 + 0.006, 0)), 0.0017, PURPLE, PART_CENTRE, 0, new Vector3(1, 0.8, 1), UMBEL_SWAY)
  // thread-like involucral bracts spreading beneath the umbel
  const rot = d.next() * TAU
  for (let i = 0; i < 7; i++) {
    const a = rot + (i / 7) * TAU + d.sym(0.3)
    const out = new Vector3(Math.cos(a), -0.35 + d.sym(0.25), Math.sin(a))
    needle(b, C.clone(), out, 0.02 + d.next() * 0.01, 0.0006, new Vector3(-Math.sin(a), 0, Math.cos(a)).cross(out), RAY, RAY_SWAY, RAY_SWAY + 0.08)
  }
}

export function buildLace(lod: 0 | 1 | 2): BufferGeometry {
  const L = layout()
  const b = new GeoBuilder()
  const d = new Rand(seedFor('lace', lod))
  if (lod === 2) {
    tube(b, [L.stem[0], L.centre], 0.0018, 3, STEM, PART_STEM, (t) => RAY_SWAY * t)
    blob(b, L.centre.clone().add(new Vector3(0, H * 0.04, 0)), 0.055, lin('#f6f4ea'), PART_PETAL, 0, new Vector3(1, 0.3, 1), UMBEL_SWAY)
    return b.build(H)
  }
  const stemPath = lod === 0 ? L.stem : [L.stem[0], L.stem[3], L.stem[6], L.stem[9]]
  tube(b, stemPath, (t) => lerp(0.0024, 0.0013, t), 3, shade(STEM, 0.75, 1.05), PART_STEM, stemSway)
  buildUmbel(b, d, L, lod)
  const leaves = lod === 0 ? L.leaves : L.leaves.slice(0, 2)
  for (const lf of leaves) buildFern(b, d, lf, lod)
  return b.build(H)
}

import { Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { TAU, lerp } from '../../../utils/math'
import { GeoBuilder, PART_PETAL, PART_STEM, lin, tube } from './kit'
import { Rand, curve, dirYawPitch, petalB, pointAt, polyLeaf, refHeightOf, seedFor, shade, tetra } from './partsB'

/**
 * Garden lupine (Lupinus polyphyllus), 0.6–1.0 m.
 *
 * LOD0: sturdy stem ending in a tall conical raceme of pea-like florets in staggered
 *       whorls (5 → 4 florets, larger at the bottom), each with a lighter upright banner
 *       and a darker keel; unopened buds crowd the tip. Four palmate leaves (7–10
 *       folded, narrow leaflets radiating like fingers) on long petioles near the base.
 * LOD1: tapered violet spike with a few protruding banners, three simplified leaves.
 * LOD2: stem line + conical spike.
 */
const SP = SPECIES[SPECIES_INDEX.lupine]
const H = refHeightOf(SP.height)

const STEM = lin(SP.stem)
const LEAF = lin(SP.leaf)
const BANNER = lin('#ffffff')
const KEEL = lin('#e4dcec')
const BUD = lin('#a9a4a4')

/** raceme from y0 to the tip */
const RACEME_Y0 = H * 0.52

interface PalmLeaf {
  petiole: Vector3[]
  yaw: number
  leaflets: number
  size: number
  tilt: number
  seed: number
}

interface Layout {
  stem: Vector3[]
  leaves: PalmLeaf[]
}

const stemSway = (t: number) => 0.32 * t ** 1.6

function layout(): Layout {
  const r = new Rand(seedFor('lupine-layout', 0))
  const top = new Vector3(r.sym(0.015), H, r.sym(0.015))
  const stem = curve(new Vector3(0, 0, 0), top, new Vector3(r.sym(0.02), 0, r.sym(0.02)), 8, r, 0.0015)
  const leaves: PalmLeaf[] = []
  const yaw0 = r.next() * TAU
  for (let i = 0; i < 4; i++) {
    const yaw = yaw0 + i * 1.7 + r.sym(0.35)
    const reach = 0.07 + r.next() * 0.06
    const y = H * (0.16 + r.next() * 0.2)
    const dir = new Vector3(Math.cos(yaw), 0, Math.sin(yaw))
    const base = pointAt(stem, 0.02 + i * 0.05).addScaledVector(dir, 0.004)
    const end = new Vector3(base.x, 0, base.z).addScaledVector(dir, reach).setY(y)
    const ctrl = new Vector3(base.x, 0, base.z).addScaledVector(dir, reach * 0.35).setY(y * 0.95)
    const petiole: Vector3[] = []
    for (let k = 0; k <= 3; k++) {
      const t = k / 3
      const u = 1 - t
      petiole.push(base.clone().multiplyScalar(u * u).addScaledVector(ctrl, 2 * u * t).addScaledVector(end, t * t))
    }
    leaves.push({ petiole, yaw, leaflets: 7 + Math.floor(r.next() * 4), size: 0.048 + r.next() * 0.016, tilt: r.range(0.05, 0.3), seed: (r.next() * 1e9) >>> 0 })
  }
  return { stem, leaves }
}

/** Oblanceolate leaflet outline (fan around the midrib point), closed. */
const LEAFLET: Array<[number, number]> = [
  [0, 0],
  [0.3, -0.72],
  [0.68, -1],
  [1, 0],
  [0.68, 1],
  [0.3, 0.72],
]
const LEAFLET_LOW: Array<[number, number]> = [
  [0.5, -1],
  [1, 0],
  [0.5, 1],
]

function buildPalm(b: GeoBuilder, lf: PalmLeaf, lod: 0 | 1): void {
  const r = new Rand(lf.seed)
  const pet = lod === 0 ? lf.petiole : [lf.petiole[0], lf.petiole[3]]
  tube(b, pet, (t) => lerp(0.0017, 0.0011, t), 3, shade(LEAF, 0.75, 1), PART_STEM, (t) => 0.05 + 0.12 * t)
  const o = lf.petiole[lf.petiole.length - 1]
  const n = lod === 0 ? lf.leaflets : Math.min(7, lf.leaflets)
  const spread = 5.2 // radians covered by the fan (gap toward the petiole)
  for (let i = 0; i < n; i++) {
    const f = n === 1 ? 0.5 : i / (n - 1)
    const a = lf.yaw + (f - 0.5) * spread + r.sym(0.07)
    const centrality = 1 - Math.abs(f - 0.5) * 2
    const len = lf.size * (0.62 + 0.38 * centrality) * r.jit(1, 0.08)
    const rise = 0.12 - lf.tilt * Math.cos(a - lf.yaw) + r.sym(0.06)
    const dir = dirYawPitch(a, rise)
    const normal = new Vector3(0, 1, 0).addScaledVector(dir, -Math.sin(rise))
    polyLeaf(b, {
      origin: o.clone().addScaledVector(dir, 0.002),
      dir,
      normal,
      length: len,
      width: len * 0.11,
      outline: lod === 0 ? LEAFLET : LEAFLET_LOW,
      hub: lod === 0 ? [0.42, 0] : [0, 0],
      closed: lod === 0,
      lift: (x, y) => (0.9 * Math.abs(y) * 0.11 + 0.1 * x - 0.32 * x * x) * len,
      color: (x) => LEAF.clone().multiplyScalar(0.72 + 0.36 * x),
      part: PART_STEM,
      sway: (x) => 0.15 + 0.3 * x,
    })
  }
}

/** Raceme with whorls of florets (LOD0). */
function buildRaceme(b: GeoBuilder, d: Rand, stem: Vector3[]): void {
  const K = 16
  const yTop = H * 0.985
  let rot = d.next() * TAU
  for (let k = 0; k < K; k++) {
    const t = k / (K - 1)
    const y = lerp(RACEME_Y0, yTop, t ** 0.92)
    const st = y / H
    const centre = pointAt(stem, st)
    const sway = stemSway(st) + 0.04
    const bud = k >= 11
    const count = k < 4 ? 6 : k < 8 ? 5 : k < 11 ? 4 : 3
    const s = 0.019 * (1 - 0.6 * t) * d.jit(1, 0.05)
    const axisR = lerp(0.0032, 0.0012, t)
    rot += TAU / count / 2 + d.sym(0.25)
    for (let i = 0; i < count; i++) {
      const a = rot + (i / count) * TAU + d.sym(0.22)
      const radial = new Vector3(Math.cos(a), 0, Math.sin(a))
      const attach = centre.clone().addScaledVector(radial, axisR).add(new Vector3(0, d.sym(0.002), 0))
      if (bud) {
        // closed bud: pointed, angled upward
        const ax = radial.clone().multiplyScalar(0.55).add(new Vector3(0, 1, 0)).normalize()
        tetra(b, attach.clone().addScaledVector(ax, s * 0.55), s * 0.42, BUD.clone().multiplyScalar(0.9 + 0.25 * (1 - t)), PART_PETAL, sway + 0.03, ax, 1.7, d.next() * TAU)
        continue
      }
      // keel + wings: elongated bead pointing outward, a little downward
      const keelDir = radial.clone().multiplyScalar(Math.cos(-0.2)).add(new Vector3(0, Math.sin(-0.2), 0))
      tetra(b, attach.clone().addScaledVector(keelDir, s * 0.6), s * 0.34, KEEL.clone().multiplyScalar(0.82), PART_PETAL, sway, keelDir, 1.75, a + d.next())
      // banner: upright, rounded, facing outward, sides reflexed back
      const lean = 0.38 + d.sym(0.12)
      const dir = new Vector3(0, Math.cos(lean), 0).addScaledVector(radial, Math.sin(lean))
      petalB(b, {
        origin: attach.clone().addScaledVector(radial, s * 0.32).add(new Vector3(0, -s * 0.12, 0)),
        dir,
        up: radial,
        length: s,
        width: s,
        profile: (u) => 0.45 + 0.55 * Math.sin(Math.PI * Math.min(1, 0.15 + u * 0.85)),
        cup: -0.35,
        curl: -0.12,
        segments: [1, 2],
        color: (u, v = 0) => BANNER.clone().multiplyScalar((0.88 + 0.3 * u) * (1 - 0.12 * v * v)),
        sway,
        rand: () => d.next(),
      })
    }
  }
  // the very tip
  const tip = stem[stem.length - 1]
  tetra(b, tip.clone().add(new Vector3(0, 0.006, 0)), 0.004, BUD.clone().multiplyScalar(0.85), PART_PETAL, stemSway(1) + 0.05, new Vector3(0, 1, 0), 1.8, d.next() * TAU)
}

/** Simplified raceme: tapered violet spike with a few banners (LOD1). */
function buildSpike(b: GeoBuilder, d: Rand, stem: Vector3[], lod: 1 | 2): void {
  const pts: Vector3[] = []
  const n = lod === 1 ? 4 : 2
  for (let i = 0; i <= n; i++) pts.push(pointAt(stem, lerp(RACEME_Y0 / H, 1, i / n)))
  const top = pts[pts.length - 1].clone().add(new Vector3(0, 0.012, 0))
  pts[pts.length - 1] = top
  const r0 = lod === 1 ? 0.026 : 0.042
  tube(b, pts, (t) => r0 * (1 - 0.88 * t ** 1.15), 4, (t) => BANNER.clone().multiplyScalar(0.78 + 0.22 * t), PART_PETAL, (t) => stemSway(lerp(RACEME_Y0 / H, 1, t)) + 0.03)
  if (lod === 2) return
  for (let i = 0; i < 12; i++) {
    const t = (i + 0.5) / 12
    const y = lerp(RACEME_Y0, H * 0.92, t)
    const a = i * 2.4 + d.sym(0.3)
    const radial = new Vector3(Math.cos(a), 0, Math.sin(a))
    const s = 0.021 * (1 - 0.55 * t)
    const attach = pointAt(stem, y / H).addScaledVector(radial, r0 * (1 - 0.85 * t) * 0.8)
    petalB(b, {
      origin: attach,
      dir: new Vector3(0, 1, 0).addScaledVector(radial, 0.45),
      up: radial,
      length: s,
      width: s * 0.9,
      segments: [1, 1],
      color: BANNER.clone().multiplyScalar(1.05),
      sway: stemSway(y / H) + 0.04,
      rand: () => d.next(),
    })
  }
}

export function buildLupine(lod: 0 | 1 | 2): BufferGeometry {
  const L = layout()
  const b = new GeoBuilder()
  const d = new Rand(seedFor('lupine', lod))
  if (lod === 2) {
    tube(b, [L.stem[0], pointAt(L.stem, RACEME_Y0 / H)], 0.003, 3, STEM, PART_STEM, (t) => stemSway(t * (RACEME_Y0 / H)))
    buildSpike(b, d, L.stem, 2)
    return b.build(H)
  }
  const stemPath = lod === 0 ? L.stem : [L.stem[0], L.stem[3], L.stem[6], L.stem[8]]
  tube(b, stemPath, (t) => lerp(0.0042, 0.0013, t ** 0.8), lod === 0 ? 5 : 3, shade(STEM, 0.7, 1.08), PART_STEM, stemSway)
  const leaves = lod === 0 ? L.leaves : L.leaves.slice(0, 3)
  for (const lf of leaves) buildPalm(b, lf, lod)
  if (lod === 0) buildRaceme(b, d, L.stem)
  else buildSpike(b, d, L.stem, 1)
  return b.build(H)
}

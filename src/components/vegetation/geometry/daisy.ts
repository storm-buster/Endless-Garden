import { Color, Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { GeoBuilder, PART_CENTRE, PART_PETAL, PART_STEM, disc, lin, tube } from './kit'
import { Rng, bead, blade, curvePoint, dirYawElev, leafPath, leafSide, makeCurve, mul, perpBasis, sampleCurve, sheet, smooth, type CurveSpec } from './partsA'

/**
 * White ox-eye daisy (Leucanthemum vulgare), ~0.35 m.
 *
 *  - thin, slightly wavy stem with two small clasping leaves
 *  - 24 narrow ray petals radiating flat or slightly drooping (grooved, blunt tips),
 *    multiplier near white with a faint warm/pink hint at the tips, shaded at the base
 *  - domed golden disc with a green involucre beneath
 *  - basal rosette of spoon-shaped leaves (long petiole, rounded blade)
 *
 * Triangles: LOD0 ≈ 660, LOD1 ≈ 80, LOD2 14.
 */
const SP = SPECIES[SPECIES_INDEX.daisy]
const H = (SP.height[0] + SP.height[1]) / 2
const RAYS = 24
const LOD1_RAYS = 14

interface RaySpec {
  phi: number
  elev: number
  length: number
  width: number
  curl: number
  skew: number
  seed: number
}

interface LeafSpec {
  base: Vector3
  dir: Vector3
  length: number
  width: number
  droop: number
  roll: number
  bend: number
  stem: boolean
}

interface Layout {
  stem: CurveSpec
  axis: Vector3
  basis: number
  rays: RaySpec[]
  leaves: LeafSpec[]
}

function layout(): Layout {
  const r = new Rng(0xda15)
  const top = dirYawElev(r.range(0, Math.PI * 2), Math.PI / 2 - r.range(0.04, 0.09)).multiplyScalar(H * 0.97)
  const axis = dirYawElev(r.range(0, Math.PI * 2), Math.PI / 2 - r.range(0.15, 0.3))
  const stem = makeCurve(r, new Vector3(0, 0, 0), new Vector3(r.signed() * 0.1, 1, r.signed() * 0.1), top, axis, 0.03)
  const rays: RaySpec[] = []
  const phi0 = r.range(0, Math.PI * 2)
  for (let i = 0; i < RAYS; i++) {
    rays.push({
      phi: phi0 + (i / RAYS) * Math.PI * 2 + r.signed() * 0.07,
      elev: r.range(-0.12, 0.12),
      length: 0.0185 * r.range(0.86, 1.1),
      width: 0.0056 * r.range(0.88, 1.12),
      curl: r.range(-0.22, 0.04),
      skew: r.signed() * 0.08,
      seed: Math.floor(r.range(1, 1e6)),
    })
  }
  const leaves: LeafSpec[] = []
  const y0 = r.range(0, Math.PI * 2)
  for (let i = 0; i < 6; i++) {
    const yaw = y0 + (i / 6) * Math.PI * 2 + r.signed() * 0.35
    leaves.push({
      base: new Vector3(r.signed() * 0.004, 0.003, r.signed() * 0.004),
      dir: dirYawElev(yaw, r.range(0.25, 0.6)),
      length: r.range(0.07, 0.1),
      width: r.range(0.016, 0.021),
      droop: r.range(0.3, 0.45),
      roll: r.signed() * 0.3,
      bend: r.signed() * 0.15,
      stem: false,
    })
  }
  for (let i = 0; i < 2; i++) {
    const t = i === 0 ? 0.28 : 0.5
    leaves.push({
      base: curvePoint(stem, t),
      dir: dirYawElev(y0 + 1 + i * 2.6, r.range(0.7, 0.95)),
      length: r.range(0.035, 0.045) * (i === 0 ? 1 : 0.8),
      width: r.range(0.006, 0.0075),
      droop: 0.12,
      roll: r.signed() * 0.4,
      bend: r.signed() * 0.1,
      stem: true,
    })
  }
  return { stem, axis, basis: r.range(0, Math.PI * 2), rays, leaves }
}

const L = layout()
const stemCol = lin(SP.stem)
const leafCol = lin(SP.leaf)
const discCol = lin(SP.centre)
const discInner = lin('#c9a425')

function stemColor(t: number): Color {
  return stemCol.clone().multiplyScalar(0.92 + 0.3 * t)
}

function rayColor(t: number, u: number): Color {
  const base = 0.62 + 0.38 * smooth(0, 0.45, t)
  const tip = smooth(0.6, 1, t)
  const groove = u === 0 ? 0.96 : 1
  return mul(base * groove, base * groove * (1 - 0.03 * tip), base * groove * (1 - 0.06 * tip))
}

export function buildDaisy(lod: 0 | 1 | 2): BufferGeometry {
  const b = new GeoBuilder()
  const top = curvePoint(L.stem, 1)
  const a = L.axis
  const [e1, e2] = perpBasis(a, L.basis)
  const headSway = 0.3
  const stemSway = (t: number) => headSway * t * t

  if (lod === 2) {
    tube(b, [new Vector3(0, 0, 0), top], 0.0025, 3, stemCol, PART_STEM, (t) => headSway * t)
    const [fw, fh] = SP.farHead
    // white dot; the upper tip is tinted yellow (the disc) for views from above
    bead(b, top.clone().addScaledVector(a, fh * 0.2), a, fw / 2, fh / 2, (k) => (k > 0.9 ? mul(1, 0.82, 0.32) : mul(0.6 + 0.35 * k)), PART_PETAL, headSway, L.basis, 0.6)
    return b.build(H)
  }

  const hi = lod === 0
  tube(b, sampleCurve(L.stem, hi ? 7 : 3), (t) => 0.0017 - 0.0005 * t, hi ? 4 : 3, stemColor, PART_STEM, stemSway)

  // ---- ray petals (rim of the disc, just under its edge)
  const rays = hi ? L.rays : Array.from({ length: LOD1_RAYS }, (_, k) => L.rays[Math.floor((k * RAYS) / LOD1_RAYS)])
  for (const ry of rays) {
    const radial = e1.clone().multiplyScalar(Math.cos(ry.phi)).addScaledVector(e2, Math.sin(ry.phi))
    const dir = radial.clone().multiplyScalar(Math.cos(ry.elev)).addScaledVector(a, Math.sin(ry.elev))
    const up = a.clone().multiplyScalar(Math.cos(ry.elev)).addScaledVector(radial, -Math.sin(ry.elev))
    const pr = new Rng(ry.seed)
    sheet(b, {
      origin: top.clone().addScaledVector(radial, 0.0062).addScaledVector(a, 0.0016),
      dir,
      up,
      length: ry.length,
      width: hi ? ry.width : ry.width * 1.45,
      profile: (t) => 0.45 + 0.55 * Math.sin(Math.min(1, t * 1.6) * Math.PI * 0.5) - 0.12 * smooth(0.85, 1, t),
      segments: hi ? [4, 2] : [1, 1],
      cup: 0.28,
      curl: ry.curl,
      tipRound: 0.12,
      skew: ry.skew,
      color: rayColor,
      part: PART_PETAL,
      sway: (t) => headSway + 0.4 * t,
      rand: () => pr.next(),
    })
  }

  // ---- disc and involucre
  disc(
    b,
    top.clone().addScaledVector(a, 0.0022),
    a,
    0.0082,
    hi ? 12 : 6,
    (rr) => discInner.clone().lerp(discCol, Math.min(1, rr * 1.3)).multiplyScalar(0.92 + 0.12 * rr),
    PART_CENTRE,
    hi ? 0.0042 : 0.0036,
    hi ? 2 : 1,
  )
  if (hi) disc(b, top.clone().addScaledVector(a, 0.0012), a.clone().negate(), 0.0074, 8, stemCol, PART_STEM, 0.0032, 1)

  // ---- leaves: basal spoons + two small clasping stem leaves
  const leaves = hi ? L.leaves : L.leaves.filter((lf, i) => !lf.stem && i % 3 !== 2)
  for (const lf of leaves) {
    const n = hi ? (lf.stem ? 3 : 6) : 2
    const side = leafSide(lf.dir, lf.roll)
    const path = leafPath(lf.base, lf.dir, lf.length, lf.droop, n, side, lf.bend)
    const spoon = (t: number) => {
      if (lf.stem) return lf.width * 0.5 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.1 + t * 0.9)), 0.6)
      const blade_ = smooth(0.25, 0.7, t)
      const tip = t > 0.78 ? Math.sqrt(Math.max(0, 1 - ((t - 0.78) / 0.22) ** 2)) : 1
      return lf.width * 0.5 * (0.12 + 0.88 * blade_) * tip
    }
    blade(b, {
      path,
      side,
      left: spoon,
      right: spoon,
      fold: hi ? 0.2 : 0,
      across: hi ? 3 : 2,
      color: (t, u) => leafCol.clone().multiplyScalar((0.8 + 0.25 * t) * (u === 0 ? 1.1 : 1)),
      part: PART_STEM,
      sway: (t) => (lf.stem ? 0.1 + 0.25 * t : 0.04 + 0.12 * t),
    })
  }
  return b.build(H)
}

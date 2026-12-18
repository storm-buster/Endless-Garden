import { Color, Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { GeoBuilder, PART_CENTRE, PART_PETAL, PART_STEM, disc, lin, tube } from './kit'
import {
  Rng,
  bead,
  blade,
  curvePoint,
  curveTangent,
  dirYawElev,
  leafPath,
  leafSide,
  makeCurve,
  mul,
  ovoid,
  perpBasis,
  sampleCurve,
  sheet,
  smooth,
} from './partsA'

/**
 * Pink garden cosmos (Cosmos bipinnatus), ~0.9 m, very airy.
 *
 *  - thin main stem with one side branch carrying a second, smaller flower, plus a bud
 *    on a short pedicel
 *  - feathery leaves: a thin rachis with thread-like lobes
 *  - 8 broad obovate petals with a toothed (3-notched) tip, faint veins, darker base,
 *    around a small domed golden centre
 *
 * Triangles: LOD0 ≈ 800, LOD1 ≈ 140, LOD2 24.
 */
const SP = SPECIES[SPECIES_INDEX.cosmos]
const H = (SP.height[0] + SP.height[1]) / 2

interface PetalSpec {
  phi: number
  elev: number
  length: number
  width: number
  cup: number
  curl: number
  skew: number
  seed: number
}

interface FlowerSpec {
  top: Vector3
  axis: Vector3
  basis: number
  scale: number
  petals: PetalSpec[]
}

interface LeafSpec {
  t: number
  dir: Vector3
  length: number
  roll: number
  lobes: { t: number; side: number; len: number; ang: number }[]
}

function flowerSpec(r: Rng, top: Vector3, axis: Vector3, scale: number): FlowerSpec {
  const petals: PetalSpec[] = []
  const phi0 = r.range(0, Math.PI * 2)
  for (let i = 0; i < 8; i++) {
    petals.push({
      phi: phi0 + (i / 8) * Math.PI * 2 + r.signed() * 0.09,
      elev: r.range(-0.05, 0.16),
      length: 0.036 * scale * r.range(0.92, 1.07),
      width: 0.021 * scale * r.range(0.9, 1.08),
      cup: r.range(0.1, 0.22),
      curl: r.range(-0.1, 0.06),
      skew: r.signed() * 0.06,
      seed: Math.floor(r.range(1, 1e6)),
    })
  }
  return { top, axis, basis: r.range(0, Math.PI * 2), scale, petals }
}

function layout() {
  const r = new Rng(0xc05)
  const yaw = r.range(0, Math.PI * 2)
  const top = dirYawElev(yaw, Math.PI / 2 - r.range(0.05, 0.1)).multiplyScalar(H * 0.96)
  const axis = dirYawElev(r.range(0, Math.PI * 2), Math.PI / 2 - r.range(0.4, 0.62))
  const main = makeCurve(r, new Vector3(0, 0, 0), new Vector3(r.signed() * 0.06, 1, r.signed() * 0.06), top, axis, 0.03)
  // side branch with a second, smaller flower
  const tb = 0.56
  const bBase = curvePoint(main, tb)
  const bYaw = yaw + Math.PI + r.signed() * 0.6
  const bTop = bBase.clone().addScaledVector(dirYawElev(bYaw, Math.PI / 2 - 0.42), H * 0.32)
  const bAxis = dirYawElev(bYaw + r.signed() * 0.5, Math.PI / 2 - r.range(0.35, 0.6))
  const branch = makeCurve(r, bBase, dirYawElev(bYaw, 0.75), bTop, bAxis, 0.03, 0.45)
  // bud on a short pedicel high on the main stem
  const tp = 0.8
  const pBase = curvePoint(main, tp)
  const pYaw = yaw + 1.9 + r.signed() * 0.4
  const pTop = pBase.clone().addScaledVector(dirYawElev(pYaw, 0.95), 0.085)
  const pedicel = makeCurve(r, pBase, dirYawElev(pYaw, 0.6), pTop, dirYawElev(pYaw, 1.25), 0.02, 0.4)
  const flowers = [flowerSpec(r, top, axis, 1), flowerSpec(r, bTop, bAxis, 0.74)]
  const leaves: LeafSpec[] = []
  const lt = [0.14, 0.27, 0.4, 0.62]
  for (let i = 0; i < lt.length; i++) {
    const lobes: LeafSpec['lobes'] = []
    for (let k = 0; k < 6; k++) {
      lobes.push({ t: 0.2 + (k >> 1) * 0.26 + r.range(0, 0.06), side: k % 2 === 0 ? 1 : -1, len: r.range(0.35, 0.55), ang: r.range(0.5, 0.85) })
    }
    leaves.push({ t: lt[i], dir: dirYawElev(yaw + i * 2.1 + r.signed() * 0.5, r.range(0.35, 0.75)), length: r.range(0.075, 0.1) * (i === 3 ? 0.75 : 1), roll: r.signed() * 0.5, lobes })
  }
  return { main, branch, pedicel, flowers, leaves, tb }
}

const L = layout()
const stemCol = lin(SP.stem)
const leafCol = lin(SP.leaf)
const centreCol = lin(SP.centre)
const centreDark = lin('#9a6e16')
const budCol = lin('#4f7a30')
const budTip = lin('#b96b86')

function stemColor(t: number): Color {
  return stemCol.clone().multiplyScalar(0.92 + 0.3 * t)
}

function petalColor(seed: number) {
  const pr = new Rng(seed)
  const vein = pr.range(0.05, 0.09)
  return (t: number, u: number): Color => {
    const base = 0.66 + 0.34 * smooth(0, 0.5, t)
    const v = base * (1 - vein * (0.5 + 0.5 * Math.cos(u * Math.PI * 3)) * smooth(0.1, 0.4, t))
    return mul(v, v * 0.98, v)
  }
}

function flower(b: GeoBuilder, f: FlowerSpec, hi: boolean, headSway: number): void {
  const a = f.axis
  const [e1, e2] = perpBasis(a, f.basis)
  for (const p of f.petals) {
    const radial = e1.clone().multiplyScalar(Math.cos(p.phi)).addScaledVector(e2, Math.sin(p.phi))
    const dir = radial.clone().multiplyScalar(Math.cos(p.elev)).addScaledVector(a, Math.sin(p.elev))
    const up = a.clone().multiplyScalar(Math.cos(p.elev)).addScaledVector(radial, -Math.sin(p.elev))
    const pr = new Rng(p.seed)
    sheet(b, {
      origin: f.top.clone().addScaledVector(radial, 0.0035 * f.scale).addScaledVector(a, 0.0012),
      dir,
      up,
      length: p.length,
      width: p.width,
      profile: (t) => 0.22 + 0.78 * Math.pow(Math.sin(Math.min(1, t / 0.82) * Math.PI * 0.5), 1.1),
      segments: hi ? (f.scale > 0.9 ? [4, 6] : [3, 6]) : [1, 2],
      cup: p.cup,
      curl: p.curl,
      teeth: hi ? 3 : 0,
      toothDepth: 0.075,
      tipRound: hi ? 0.04 : 0.1,
      crinkle: hi ? 0.0008 : 0,
      skew: p.skew,
      color: petalColor(p.seed),
      part: PART_PETAL,
      sway: (t) => headSway + 0.5 * t,
      rand: () => pr.next(),
    })
  }
  disc(
    b,
    f.top.clone().addScaledVector(a, 0.0022),
    a,
    0.0058 * f.scale,
    hi ? 8 : 5,
    (rr) => centreDark.clone().lerp(centreCol, Math.min(1, rr * 1.4)),
    PART_CENTRE,
    0.0032 * f.scale,
    hi && f.scale > 0.9 ? 2 : 1,
  )
}

export function buildCosmos(lod: 0 | 1 | 2): BufferGeometry {
  const b = new GeoBuilder()
  const headSway = 0.4
  const mainSway = (t: number) => headSway * t * t
  const swayAtBranch = mainSway(L.tb)

  if (lod === 2) {
    const [fw, fh] = SP.farHead
    tube(b, [new Vector3(0, 0, 0), L.main.top], 0.003, 3, stemCol, PART_STEM, (t) => headSway * t)
    const f0 = L.flowers[0]
    const f1 = L.flowers[1]
    bead(b, f0.top.clone().addScaledVector(f0.axis, fh * 0.15), f0.axis, fw / 2, fh / 2, (k) => mul(0.6 + 0.35 * k), PART_PETAL, headSway, f0.basis, 0.5)
    bead(b, f1.top.clone().addScaledVector(f1.axis, fh * 0.1), f1.axis, fw * 0.32, fh * 0.32, (k) => mul(0.6 + 0.35 * k), PART_PETAL, headSway * 0.8, f1.basis, 0.5)
    // the side branch as a flat ribbon (2 triangles)
    const bb = L.branch.base
    const bt = L.branch.top
    blade(b, { path: [bb, bt], side: leafSide(bt.clone().sub(bb), 1.2), left: () => 0.0025, right: () => 0.0025, across: 2, color: () => stemCol, sway: (t) => swayAtBranch + (headSway * 0.8 - swayAtBranch) * t })
    return b.build(H)
  }

  const hi = lod === 0
  tube(b, sampleCurve(L.main, hi ? 8 : 4), (t) => 0.0026 - 0.0011 * t, hi ? 4 : 3, stemColor, PART_STEM, mainSway)
  tube(b, sampleCurve(L.branch, hi ? 4 : 2), (t) => 0.0017 - 0.0005 * t, 3, stemColor, PART_STEM, (t) => swayAtBranch + (headSway * 0.85 - swayAtBranch) * t)
  flower(b, L.flowers[0], hi, headSway)
  flower(b, L.flowers[1], hi, headSway * 0.85)

  // ---- bud on a short pedicel
  const pSway = mainSway(0.8)
  tube(b, sampleCurve(L.pedicel, hi ? 2 : 1), 0.0011, 3, stemColor, PART_STEM, (t) => pSway + 0.1 * t)
  const pTop = curvePoint(L.pedicel, 1)
  const pDir = curveTangent(L.pedicel, 1)
  const bc = pTop.clone().addScaledVector(pDir, 0.0055)
  if (hi) ovoid(b, bc, pDir, 0.0048, 0.0065, 2, 5, (t) => budCol.clone().lerp(budTip, smooth(0.45, 1, t)), PART_CENTRE, pSway + 0.12, 0, 0.2)
  else bead(b, bc, pDir, 0.005, 0.0065, budCol, PART_CENTRE, pSway + 0.12)

  // ---- feathery leaves: rachis + thread lobes
  const leaves = hi ? L.leaves : L.leaves.slice(0, 3)
  for (const lf of leaves) {
    const base = curvePoint(L.main, lf.t)
    const side = leafSide(lf.dir, lf.roll)
    const n = hi ? 3 : 1
    const path = leafPath(base, lf.dir, lf.length, 0.25, n, side, 0)
    const sw0 = mainSway(lf.t)
    const leafSway = (t: number) => sw0 + 0.35 * t
    blade(b, {
      path,
      side,
      left: (t) => 0.0009 * (1 - 0.6 * t),
      right: (t) => 0.0009 * (1 - 0.6 * t),
      across: 2,
      color: (t) => leafCol.clone().multiplyScalar(0.85 + 0.2 * t),
      part: PART_STEM,
      sway: leafSway,
    })
    const lobes = hi ? lf.lobes : lf.lobes.slice(0, 2)
    for (const lb of lobes) {
      // point on the (sagging) rachis
      const p0 = base.clone().addScaledVector(lf.dir.clone().normalize(), lf.length * lb.t)
      p0.y -= 0.25 * lf.length * lb.t * lb.t
      const ld = lf.dir.clone().normalize().multiplyScalar(Math.cos(lb.ang)).addScaledVector(side, lb.side * Math.sin(lb.ang)).normalize()
      ld.y += 0.15
      const len = lf.length * lb.len * (1 - 0.4 * lb.t)
      const p1 = p0.clone().addScaledVector(ld.normalize(), len)
      p1.y -= len * 0.15
      blade(b, {
        path: [p0, p1],
        side: leafSide(ld, lf.roll),
        left: (t) => 0.0007 * (1 - 0.5 * t),
        right: (t) => 0.0007 * (1 - 0.5 * t),
        across: 2,
        color: (t) => leafCol.clone().multiplyScalar(0.9 + 0.2 * t),
        part: PART_STEM,
        sway: (t) => leafSway(lb.t) + 0.3 * t,
      })
    }
  }
  return b.build(H)
}

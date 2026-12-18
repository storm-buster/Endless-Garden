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
  type CurveSpec,
} from './partsA'

/**
 * Blue cornflower (Centaurea cyanus), ~0.55 m.
 *
 *  - slim grey-green stem, branched once (side shoot with a scaly bud)
 *  - narrow linear leaves along the lower two thirds
 *  - scaly, urn-shaped bract cup (green scales with dark fringed rims)
 *  - 9 funnel-like ray florets (strongly cupped, flaring, deeply jagged mouths) around a
 *    tuft of small dark purple-blue disc florets
 *
 * Triangles: LOD0 ≈ 720, LOD1 ≈ 130, LOD2 14.
 */
const SP = SPECIES[SPECIES_INDEX.cornflower]
const H = (SP.height[0] + SP.height[1]) / 2
const FLORETS = 9
const LOD1_FLORETS = 8

interface FloretSpec {
  phi: number
  elev: number
  length: number
  width: number
  curl: number
  skew: number
  seed: number
}

interface LeafSpec {
  t: number
  dir: Vector3
  length: number
  width: number
  droop: number
  roll: number
  bend: number
}

interface Layout {
  stem: CurveSpec
  axis: Vector3
  basis: number
  florets: FloretSpec[]
  inner: { phi: number; elev: number; len: number }[]
  branch: CurveSpec
  tb: number
  leaves: LeafSpec[]
}

function layout(): Layout {
  const r = new Rng(0xc0f1)
  const yaw = r.range(0, Math.PI * 2)
  const top = dirYawElev(yaw, Math.PI / 2 - r.range(0.04, 0.09)).multiplyScalar(H * 0.97)
  const axis = dirYawElev(r.range(0, Math.PI * 2), Math.PI / 2 - r.range(0.18, 0.36))
  const stem = makeCurve(r, new Vector3(0, 0, 0), new Vector3(r.signed() * 0.08, 1, r.signed() * 0.08), top, axis, 0.025)
  const florets: FloretSpec[] = []
  const phi0 = r.range(0, Math.PI * 2)
  for (let i = 0; i < FLORETS; i++) {
    florets.push({
      phi: phi0 + (i / FLORETS) * Math.PI * 2 + r.signed() * 0.12,
      elev: r.range(0.12, 0.42),
      length: 0.0165 * r.range(0.88, 1.1),
      width: 0.0125 * r.range(0.88, 1.1),
      curl: r.range(-0.08, 0.1),
      skew: r.signed() * 0.1,
      seed: Math.floor(r.range(1, 1e6)),
    })
  }
  const inner: Layout['inner'] = []
  for (let i = 0; i < 7; i++) inner.push({ phi: phi0 + i * 0.9 + r.signed() * 0.3, elev: r.range(0.9, 1.3), len: r.range(0.0045, 0.006) })
  const tb = 0.62
  const bBase = curvePoint(stem, tb)
  const bYaw = yaw + Math.PI * 0.8 + r.signed() * 0.5
  const bTop = bBase.clone().addScaledVector(dirYawElev(bYaw, Math.PI / 2 - 0.45), H * 0.24)
  const branch = makeCurve(r, bBase, dirYawElev(bYaw, 0.8), bTop, dirYawElev(bYaw, 1.25), 0.02, 0.4)
  const leaves: LeafSpec[] = []
  const lts = [0.05, 0.12, 0.2, 0.29, 0.38, 0.48, 0.58]
  for (let i = 0; i < lts.length; i++) {
    leaves.push({
      t: lts[i],
      dir: dirYawElev(yaw + i * 2.5 + r.signed() * 0.5, r.range(0.55, 1.0)),
      length: r.range(0.075, 0.1) * (1 - i * 0.075),
      width: r.range(0.0048, 0.006) * (1 - i * 0.05),
      droop: r.range(0.12, 0.3),
      roll: r.signed() * 0.4,
      bend: r.signed() * 0.15,
    })
  }
  return { stem, axis, basis: r.range(0, Math.PI * 2), florets, inner, branch, tb, leaves }
}

const L = layout()
const stemCol = lin(SP.stem)
const leafCol = lin(SP.leaf)
const centreCol = lin(SP.centre)
const antherCol = lin('#3b2c6e')
const bractCol = lin('#6f8a55')
const fringeCol = lin('#4a4030')

function stemColor(t: number): Color {
  return stemCol.clone().multiplyScalar(0.92 + 0.3 * t)
}

function floretColor(seed: number) {
  const pr = new Rng(seed)
  const k = pr.range(0.92, 1.06)
  return (t: number, u: number): Color => {
    const v = (0.42 + 0.6 * smooth(0, 0.75, t)) * k * (1 - 0.06 * Math.abs(u))
    return mul(v * 0.96, v, v)
  }
}

/** bract scales: green with darker fringed rims (alternating rings) */
function bractColor(t: number, ring: number): Color {
  const rim = ring % 2 === 1 ? 0.55 : 0
  return bractCol.clone().multiplyScalar(0.75 + 0.35 * t).lerp(fringeCol, rim)
}

export function buildCornflower(lod: 0 | 1 | 2): BufferGeometry {
  const b = new GeoBuilder()
  const top = curvePoint(L.stem, 1)
  const a = L.axis
  const [e1, e2] = perpBasis(a, L.basis)
  const headSway = 0.32
  const stemSway = (t: number) => headSway * t * t

  if (lod === 2) {
    tube(b, [new Vector3(0, 0, 0), top], 0.0028, 3, stemCol, PART_STEM, (t) => headSway * t)
    const [fw, fh] = SP.farHead
    bead(b, top.clone().addScaledVector(a, fh * 0.4), a, fw / 2, fh / 2, (k) => mul(0.55 + 0.42 * k), PART_PETAL, headSway, L.basis, 0.6)
    return b.build(H)
  }

  const hi = lod === 0
  tube(b, sampleCurve(L.stem, hi ? 7 : 3), (t) => 0.0019 - 0.0006 * t, hi ? 4 : 3, stemColor, PART_STEM, stemSway)

  // ---- bract cup (urn), florets attach around its rim
  const cupH = 0.0125
  const cupC = top.clone().addScaledVector(a, cupH * 0.45)
  if (hi) ovoid(b, cupC, a, 0.0047, cupH * 0.5, 4, 7, bractColor, PART_STEM, headSway, L.basis, 0.35)
  else bead(b, cupC, a, 0.0052, cupH * 0.5, bractCol, PART_STEM, headSway, L.basis)
  const rim = top.clone().addScaledVector(a, cupH * 0.78)

  // ---- ray florets: funnels flaring outward with jagged mouths
  const florets = hi ? L.florets : L.florets.slice(0, LOD1_FLORETS)
  for (const f of florets) {
    const radial = e1.clone().multiplyScalar(Math.cos(f.phi)).addScaledVector(e2, Math.sin(f.phi))
    const dir = radial.clone().multiplyScalar(Math.cos(f.elev)).addScaledVector(a, Math.sin(f.elev))
    const up = a.clone().multiplyScalar(Math.cos(f.elev)).addScaledVector(radial, -Math.sin(f.elev))
    const pr = new Rng(f.seed)
    sheet(b, {
      origin: rim.clone().addScaledVector(radial, 0.0028),
      dir,
      up,
      length: f.length,
      width: hi ? f.width : f.width * 1.15,
      profile: (t) => 0.16 + 0.84 * Math.pow(t, 1.35),
      segments: hi ? [3, 8] : [1, 4],
      tPow: 0.85,
      cup: hi ? 1.05 : 0.6,
      curl: f.curl,
      teeth: hi ? 4 : 2,
      toothDepth: hi ? 0.2 : 0.18,
      skew: f.skew,
      color: floretColor(f.seed),
      part: PART_PETAL,
      sway: (t) => headSway + 0.35 * t,
      rand: () => pr.next(),
    })
  }

  // ---- disc florets: dark purple-blue tuft
  disc(b, rim.clone().addScaledVector(a, 0.0006), a, 0.0042, hi ? 8 : 5, (rr) => centreCol.clone().multiplyScalar(0.8 + 0.4 * rr), PART_CENTRE, 0.002, 1)
  if (hi) {
    for (const f of L.inner) {
      const radial = e1.clone().multiplyScalar(Math.cos(f.phi)).addScaledVector(e2, Math.sin(f.phi))
      const d = radial.clone().multiplyScalar(Math.cos(f.elev)).addScaledVector(a, Math.sin(f.elev))
      const c = rim.clone().addScaledVector(radial, 0.0022).addScaledVector(d, f.len * 0.5)
      bead(b, c, d, 0.0011, f.len * 0.5, (k) => (k > 0.9 ? antherCol : centreCol), PART_CENTRE, headSway + 0.05, f.phi)
    }
  }

  // ---- side branch with a scaly bud
  const sb = stemSway(L.tb)
  tube(b, sampleCurve(L.branch, hi ? 3 : 2), (t) => 0.0014 - 0.0003 * t, 3, stemColor, PART_STEM, (t) => sb + (headSway * 0.9 - sb) * t)
  const bTop = curvePoint(L.branch, 1)
  const bDir = curveTangent(L.branch, 1)
  const budC = bTop.clone().addScaledVector(bDir, 0.0045)
  if (hi) ovoid(b, budC, bDir, 0.0036, 0.005, 2, 5, (t, ring) => bractColor(t, ring + 1).lerp(lin('#4b5fb0'), smooth(0.8, 1, t) * 0.6), PART_STEM, headSway * 0.9)
  else bead(b, budC, bDir, 0.004, 0.0052, bractCol, PART_STEM, headSway * 0.9)

  // ---- narrow leaves
  const leaves = hi ? L.leaves : L.leaves.slice(0, 3)
  for (const lf of leaves) {
    const base = curvePoint(L.stem, lf.t)
    const side = leafSide(lf.dir, lf.roll)
    const path = leafPath(base, lf.dir, lf.length, lf.droop, hi ? 4 : 2, side, lf.bend)
    const hw = (t: number) => lf.width * 0.5 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.08 + t * 0.92)), 0.55) * (1 - 0.3 * t)
    const sw0 = stemSway(lf.t)
    blade(b, {
      path,
      side,
      left: hw,
      right: hw,
      fold: hi ? 0.3 : 0,
      across: hi ? 3 : 2,
      color: (t, u) => leafCol.clone().multiplyScalar((0.82 + 0.25 * t) * (u === 0 ? 1.1 : 1)),
      part: PART_STEM,
      sway: (t) => sw0 + 0.3 * t,
    })
  }
  return b.build(H)
}

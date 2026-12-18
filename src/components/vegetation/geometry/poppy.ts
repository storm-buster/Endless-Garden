import { Color, Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { GeoBuilder, PART_CENTRE, PART_PETAL, PART_STEM, disc, lin, tube } from './kit'
import {
  Rng,
  bead,
  blade,
  clamp01,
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
 * Red field poppy (Papaver rhoeas), ~0.6 m.
 *
 *  - one thin, gently wavy stem; the flower faces up and a little sideways
 *  - a cup of 4 broad, rounded, crinkled petals (2 outer, 2 inner), each with a black
 *    basal blotch (vertex colour multiplier on the per-instance red)
 *  - green seed capsule with a dark stigma disc, ringed by a dark stamen crown
 *  - deeply lobed leaves low on the stem, plus a second stem with a nodding hairy bud
 *
 * Triangles: LOD0 ≈ 700, LOD1 ≈ 146, LOD2 14.
 */
const SP = SPECIES[SPECIES_INDEX.poppy]
const H = (SP.height[0] + SP.height[1]) / 2

interface PetalSpec {
  phi: number
  elev: number
  length: number
  width: number
  cup: number
  curl: number
  skew: number
  inner: boolean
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
  phase: number
}

interface Layout {
  stem: CurveSpec
  axis: Vector3
  basisAngle: number
  petals: PetalSpec[]
  leaves: LeafSpec[]
  budStem: CurveSpec
  budDir: Vector3
}

function layout(): Layout {
  const r = new Rng(0x9077)
  const lean = dirYawElev(r.range(0, Math.PI * 2), Math.PI / 2 - r.range(0.04, 0.1))
  const top = lean.clone().multiplyScalar(H * 0.96)
  // flower faces up, tilted 12–22° toward one side
  const axis = dirYawElev(r.range(0, Math.PI * 2), Math.PI / 2 - r.range(0.2, 0.38))
  const stem = makeCurve(r, new Vector3(0, 0, 0), new Vector3(r.signed() * 0.08, 1, r.signed() * 0.08), top, axis, 0.014)
  const phi0 = r.range(0, Math.PI * 2)
  const petals: PetalSpec[] = []
  for (let i = 0; i < 4; i++) {
    const inner = i % 2 === 1
    petals.push({
      phi: phi0 + (i * Math.PI) / 2 + r.signed() * 0.12,
      elev: inner ? r.range(0.62, 0.78) : r.range(0.42, 0.55),
      length: (inner ? 0.039 : 0.045) * r.range(0.93, 1.07),
      width: (inner ? 0.054 : 0.062) * r.range(0.93, 1.06),
      cup: r.range(0.32, 0.45),
      curl: r.range(-0.12, 0.05),
      skew: r.signed() * 0.06,
      inner,
      seed: Math.floor(r.range(1, 1e6)),
    })
  }
  const leaves: LeafSpec[] = []
  const ly = r.range(0, Math.PI * 2)
  for (let i = 0; i < 3; i++) {
    const onStem = i === 2
    const t = onStem ? 0.2 : 0
    const base = onStem ? curvePoint(stem, t) : new Vector3(r.signed() * 0.01, 0.004, r.signed() * 0.01)
    const yaw = ly + i * 2.3 + r.signed() * 0.4
    leaves.push({
      base,
      dir: dirYawElev(yaw, onStem ? r.range(0.6, 0.8) : r.range(0.45, 0.7)),
      length: onStem ? r.range(0.075, 0.09) : r.range(0.11, 0.14),
      width: onStem ? r.range(0.017, 0.021) : r.range(0.024, 0.03),
      droop: onStem ? r.range(0.15, 0.25) : r.range(0.45, 0.6),
      roll: r.signed() * 0.35,
      bend: r.signed() * 0.12,
      phase: r.range(0, 1),
    })
  }
  // second stem with a nodding bud (shepherd's crook)
  const budYaw = r.range(0, Math.PI * 2)
  const budTop = dirYawElev(budYaw, Math.PI / 2 - 0.18).multiplyScalar(H * 0.7)
  const budDir = dirYawElev(budYaw + 0.4, -r.range(0.75, 1.0))
  const budStem = makeCurve(r, new Vector3(0.006, 0, -0.004), new Vector3(0.05, 1, 0), budTop, budDir, 0.012, 0.45)
  return { stem, axis, basisAngle: r.range(0, Math.PI * 2), petals, leaves, budStem, budDir }
}

const L = layout()

const stemCol = lin(SP.stem)
const leafCol = lin(SP.leaf)
const centreCol = lin(SP.centre)
const stigmaCol = lin('#2a2030')
const stamenCol = lin('#18141a')
const antherCol = lin('#2e2836')

function stemColor(t: number): Color {
  return stemCol.clone().multiplyScalar(0.9 + 0.3 * t)
}

/** petal colour multiplier: black basal blotch, red body slightly lighter toward the rim */
function petalColor(seed: number) {
  const pr = new Rng(seed)
  const bl = pr.range(0.36, 0.42)
  return (t: number, u: number): Color => {
    const edge = bl * (1 - 0.5 * u * u)
    const k = smooth(edge - 0.05, edge + 0.05, t)
    const body = (0.8 + 0.22 * Math.pow(t, 0.7)) * (1 + 0.04 * Math.sin(u * 7.3 + seed))
    const v = 0.025 + (body - 0.025) * k
    // a faint warm ring just outside the blotch
    return mul(v * (1 + 0.08 * (1 - Math.abs(k - 0.5) * 2)), v, v)
  }
}

function rngFn(seed: number): () => number {
  const r = new Rng(seed)
  return () => r.next()
}

function headFrame(top: Vector3) {
  const a = L.axis
  const [e1, e2] = perpBasis(a, L.basisAngle)
  return { a, e1, e2, top }
}

export function buildPoppy(lod: 0 | 1 | 2): BufferGeometry {
  const b = new GeoBuilder()
  const top = curvePoint(L.stem, 1)
  const { a, e1, e2 } = headFrame(top)
  const headSway = 0.35
  const stemSway = (t: number) => headSway * t * t
  const stemR = (t: number) => 0.0023 - 0.0008 * t + 0.0009 * smooth(0.94, 1, t)

  if (lod === 2) {
    tube(b, [new Vector3(0, 0, 0), top], 0.003, 3, stemCol, PART_STEM, (t) => headSway * t)
    const [fw, fh] = SP.farHead
    bead(b, top.clone().addScaledVector(a, fh * 0.42), a, fw / 2, fh / 2, (k) => mul(0.55 + 0.4 * k), PART_PETAL, headSway, L.basisAngle, 0.45)
    return b.build(H)
  }

  const hi = lod === 0
  // ---- stem
  tube(b, sampleCurve(L.stem, hi ? 9 : 4), stemR, hi ? 4 : 3, stemColor, PART_STEM, stemSway)

  // ---- petals (outer pair first so the inner pair sits inside the cup)
  const order = [0, 2, 1, 3]
  for (const i of order) {
    const p = L.petals[i]
    const radial = e1.clone().multiplyScalar(Math.cos(p.phi)).addScaledVector(e2, Math.sin(p.phi))
    const dir = radial.clone().multiplyScalar(Math.cos(p.elev)).addScaledVector(a, Math.sin(p.elev))
    const up = a.clone().multiplyScalar(Math.cos(p.elev)).addScaledVector(radial, -Math.sin(p.elev))
    const origin = top
      .clone()
      .addScaledVector(radial, p.inner ? 0.0028 : 0.0038)
      .addScaledVector(a, p.inner ? 0.0026 : 0.0012)
    sheet(b, {
      origin,
      dir,
      up,
      length: p.length,
      width: p.width,
      profile: (t) => (0.16 + 0.84 * Math.pow(Math.sin(Math.min(1, t / 0.72) * Math.PI * 0.5), 0.9)) * (1 - 0.1 * smooth(0.75, 1, t)),
      segments: hi ? [7, 6] : [3, 3],
      tPow: hi ? 1.55 : 2,
      cup: p.cup,
      curl: p.curl,
      tipRound: 0.3,
      crinkle: hi ? 0.0024 : 0.001,
      skew: p.skew,
      color: petalColor(p.seed),
      part: PART_PETAL,
      sway: (t) => headSway + 0.45 * t,
      rand: rngFn(p.seed),
    })
  }

  // ---- centre: capsule, stigma disc, stamen crown
  if (hi) {
    ovoid(b, top.clone().addScaledVector(a, 0.0072), a, 0.0048, 0.0062, 3, 6, (t) => centreCol.clone().multiplyScalar(0.75 + 0.45 * t), PART_CENTRE, headSway, 0, 0.25)
    disc(b, top.clone().addScaledVector(a, 0.0128), a, 0.0054, 8, (rr) => stigmaCol.clone().multiplyScalar(0.8 + 0.6 * rr), PART_CENTRE, 0.0014, 1)
    // stamen crown: a jagged dark ring around the capsule
    const n = 18
    const cr = new Rng(0x57a)
    const low: number[] = []
    const high: number[] = []
    const pos = new Vector3()
    const nrm = new Vector3()
    for (let k = 0; k < n; k++) {
      const ph = (k / n) * Math.PI * 2
      const d = e1.clone().multiplyScalar(Math.cos(ph)).addScaledVector(e2, Math.sin(ph))
      pos.copy(top).addScaledVector(d, 0.0042).addScaledVector(a, 0.0015)
      nrm.copy(d).addScaledVector(a, 0.4)
      low.push(b.vertex(pos, nrm, stamenCol, PART_CENTRE, headSway))
      const hk = k % 2 === 0 ? 1 : 0.72
      pos
        .copy(top)
        .addScaledVector(d, (0.0082 + cr.signed() * 0.001) * (0.9 + 0.1 * hk))
        .addScaledVector(a, (0.0072 + cr.signed() * 0.001) * hk)
      nrm.copy(d).addScaledVector(a, 1.2)
      high.push(b.vertex(pos, nrm, antherCol, PART_CENTRE, headSway + 0.1))
    }
    for (let k = 0; k < n; k++) {
      const k1 = (k + 1) % n
      b.quad(low[k], low[k1], high[k1], high[k])
    }
  } else {
    bead(b, top.clone().addScaledVector(a, 0.006), a, 0.0075, 0.0065, (k) => (k > 0.9 ? stigmaCol : centreCol), PART_CENTRE, headSway, L.basisAngle, 0.8)
  }

  // ---- leaves: deeply lobed, alternating lobes on the two sides
  const leafCount = hi ? 3 : 2
  for (let i = 0; i < leafCount; i++) {
    const lf = L.leaves[i]
    const n = hi ? 12 : 4
    const side = leafSide(lf.dir, lf.roll)
    const path = leafPath(lf.base, lf.dir, lf.length, lf.droop, n, side, lf.bend)
    const env = (t: number) => Math.pow(Math.sin(Math.PI * Math.min(1, 0.06 + t * 0.94)), 0.65) * (0.35 + 0.65 * smooth(0.0, 0.3, t))
    const lobes = 4.2
    const lobe = (t: number, off: number) => (hi ? 0.3 + 0.7 * Math.pow(Math.abs(Math.sin(Math.PI * (lobes * t + off))), 0.7) : 0.65)
    const hw = lf.width * 0.5
    blade(b, {
      path,
      side,
      left: (t) => hw * env(t) * lobe(t, lf.phase),
      right: (t) => hw * env(t) * lobe(t, lf.phase + 0.5),
      fold: hi ? 0.25 : 0,
      across: hi ? 3 : 2,
      color: (t, u) => leafCol.clone().multiplyScalar((1.0 + 0.25 * t) * (u === 0 ? 1.12 : 1)),
      part: PART_STEM,
      sway: (t) => 0.05 + 0.35 * t,
    })
  }

  // ---- nodding bud on its own stem
  const budTop = curvePoint(L.budStem, 1)
  const budDir = curveTangent(L.budStem, 1)
  tube(b, sampleCurve(L.budStem, hi ? 6 : 3), (t) => 0.0017 - 0.0004 * t, 3, stemColor, PART_STEM, (t) => 0.3 * t * t)
  const budC = budTop.clone().addScaledVector(budDir, 0.008)
  const budCol = (t: number) => leafCol.clone().multiplyScalar(0.75 + 0.45 * clamp01(1 - t))
  if (hi) ovoid(b, budC, budDir, 0.0052, 0.0088, 3, 6, budCol, PART_STEM, 0.3, 0.3, -0.2)
  else bead(b, budC, budDir, 0.0058, 0.009, leafCol, PART_STEM, 0.3, 0.3)

  return b.build(H)
}

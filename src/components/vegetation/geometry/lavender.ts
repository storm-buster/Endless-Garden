import { Color, Vector3, type BufferGeometry } from 'three'
import { SPECIES, SPECIES_INDEX } from '../../../systems/terrain/species'
import { GeoBuilder, PART_PETAL, PART_STEM, lin, tube } from './kit'
import { Rng, bead, curvePoint, curveTangent, dirYawElev, leafTri, makeCurve, mul, sampleCurve, type CurveSpec } from './partsA'

/**
 * Lavender (Lavandula angustifolia) — one instance is a whole clump, ~0.58 m.
 *
 *  - 13 thin, stiff, slightly splayed flower stems rising from a woody crown
 *  - each ends in an interrupted spike of 8 floret whorls (6-triangle beads, petal part so
 *    they take the violet tint; darker and sparser toward the bottom of the spike)
 *  - a mound of ~50 narrow grey-green needle leaves (one triangle each) around the base
 *
 * Triangles: LOD0 ≈ 830, LOD1 ≈ 154, LOD2 24.
 */
const SP = SPECIES[SPECIES_INDEX.lavender]
const H = (SP.height[0] + SP.height[1]) / 2
const STEMS = 13
const LOD1_STEMS = 10
const WHORLS = 8
const LEAVES = 50
const LOD1_LEAVES = 14

interface StemSpec {
  curve: CurveSpec
  spike: number
  whorlRot: number[]
  whorlJit: number[]
  rank: number
}

interface LeafSpec {
  base: Vector3
  dir: Vector3
  length: number
  width: number
  droop: number
  roll: number
}

function layout() {
  const r = new Rng(0x1a7e)
  const stems: StemSpec[] = []
  const yaw0 = r.range(0, Math.PI * 2)
  for (let i = 0; i < STEMS; i++) {
    // golden-angle spread around the crown, outer stems splay more
    const yaw = yaw0 + i * 2.39996 + r.signed() * 0.3
    const ring = Math.sqrt((i + 0.5) / STEMS)
    const base = new Vector3(Math.cos(yaw) * ring * 0.035, 0.0, Math.sin(yaw) * ring * 0.035)
    const lean = 0.05 + ring * 0.22 + r.range(0, 0.06)
    const len = H * (0.97 - ring * 0.12) * r.range(0.92, 1.06)
    const dir = dirYawElev(yaw + r.signed() * 0.25, Math.PI / 2 - lean)
    const top = base.clone().addScaledVector(dir, len)
    const curve = makeCurve(r, base, dirYawElev(yaw, Math.PI / 2 - lean * 0.6), top, dir, 0.012, 0.4)
    const whorlRot: number[] = []
    const whorlJit: number[] = []
    for (let k = 0; k < WHORLS; k++) {
      whorlRot.push(r.range(0, Math.PI))
      whorlJit.push(r.range(0.85, 1.15))
    }
    stems.push({ curve, spike: r.range(0.2, 0.26), whorlRot, whorlJit, rank: len })
  }
  // LOD1 keeps the tallest stems (they carry the silhouette)
  const byHeight = stems.map((s, i) => [s.rank, i] as const).sort((x, y) => y[0] - x[0])
  const lod1 = new Set(byHeight.slice(0, LOD1_STEMS).map(([, i]) => i))
  const leaves: LeafSpec[] = []
  for (let i = 0; i < LEAVES; i++) {
    const yaw = r.range(0, Math.PI * 2)
    const rr = Math.sqrt(r.next()) * 0.055
    const y = r.range(0.0, 0.13) * (1 - rr * 6)
    leaves.push({
      base: new Vector3(Math.cos(yaw) * rr, Math.max(0, y), Math.sin(yaw) * rr),
      // outer leaves splay out, inner ones stand up
      dir: dirYawElev(yaw + r.signed() * 0.5, r.range(0.55, 1.0) + (0.055 - rr) * 6),
      length: r.range(0.04, 0.075),
      width: r.range(0.005, 0.0068),
      droop: r.range(0.05, 0.3),
      roll: r.signed() * 0.6,
    })
  }
  return { stems, lod1, leaves }
}

const L = layout()
const stemCol = lin(SP.stem)
const leafCol = lin(SP.leaf)

function stemColor(t: number): Color {
  return stemCol.clone().multiplyScalar(0.85 + 0.35 * t)
}

export function buildLavender(lod: 0 | 1 | 2): BufferGeometry {
  const b = new GeoBuilder()

  if (lod === 2) {
    // grey-green mound + two overlapping violet masses (the spikes seen from afar)
    const [fw, fh] = SP.farHead
    bead(b, new Vector3(0, 0.1, 0), new Vector3(0, 1, 0), 0.15, 0.11, leafCol.clone().multiplyScalar(0.8), PART_STEM, 0.05, 0.3, 1, 0.85)
    const d = dirYawElev(0.6, 0)
    const yc = H * 0.78
    bead(b, new Vector3(0, yc, 0).addScaledVector(d, fw * 0.2), new Vector3(0.08, 1, 0), fw * 0.3, fh * 0.42, (k) => mul(0.6 + 0.35 * k), PART_PETAL, 0.2, 0.5, 0.9, 0.8)
    bead(b, new Vector3(0, yc * 0.97, 0).addScaledVector(d, -fw * 0.2), new Vector3(-0.08, 1, 0.04), fw * 0.28, fh * 0.4, (k) => mul(0.6 + 0.35 * k), PART_PETAL, 0.2, 1.3, 0.9, 0.8)
    return b.build(H)
  }

  const hi = lod === 0
  L.stems.forEach((s, i) => {
    if (!hi && !L.lod1.has(i)) return
    const sway = (t: number) => 0.22 * t * t
    tube(b, hi ? sampleCurve(s.curve, 2) : [curvePoint(s.curve, 0), curvePoint(s.curve, 1)], (t) => 0.0013 - 0.0005 * t, 3, stemColor, PART_STEM, sway)
    const t0 = 1 - s.spike
    if (hi) {
      for (let k = 0; k < WHORLS; k++) {
        const q = k / (WHORLS - 1)
        // whorls are spaced apart at the bottom of the spike and crowd together at the top
        const sPos = 1 - Math.pow(1 - q, 1.6)
        const t = t0 + (1 - t0) * (0.03 + 0.94 * sPos)
        const c = curvePoint(s.curve, t)
        const ax = curveTangent(s.curve, t)
        const taper = 1 - 0.45 * q * q
        const shade = k === WHORLS - 1 ? 0.78 : 0.66 + 0.36 * q
        bead(
          b,
          c,
          ax,
          0.0058 * taper * s.whorlJit[k],
          0.0056 * (0.9 + 0.15 * q),
          (kk) => mul(shade * (0.88 + 0.2 * kk), shade * (0.84 + 0.2 * kk), shade * (0.92 + 0.16 * kk)),
          PART_PETAL,
          sway(t) + 0.05,
          s.whorlRot[k],
          1,
          0.85,
          3,
        )
      }
    } else {
      // one elongated violet spindle per spike, slightly fattened to keep the colour mass
      const tm = t0 + (1 - t0) * 0.55
      const c = curvePoint(s.curve, tm)
      const ax = curveTangent(s.curve, tm)
      const len = s.curve.base.distanceTo(s.curve.top) * s.spike
      bead(b, c, ax, 0.0075, len * 0.55, (kk) => mul(0.7 + 0.3 * kk), PART_PETAL, sway(tm) + 0.05, s.whorlRot[0], 0.9, 0.75)
    }
  })

  // ---- basal leaves
  const leafN = hi ? L.leaves.length : LOD1_LEAVES
  const leafBase = leafCol.clone().multiplyScalar(0.8)
  const leafTip = leafCol.clone().multiplyScalar(1.15)
  for (let i = 0; i < leafN; i++) {
    const lf = L.leaves[hi ? i : Math.floor((i * LEAVES) / LOD1_LEAVES)]
    const w = hi ? lf.width : lf.width * 1.6
    leafTri(b, lf.base, lf.dir, lf.length, w * 0.5, lf.roll, leafBase, leafTip, 0.02, 0.1, lf.droop)
  }
  return b.build(H)
}

import { Vector3, type BufferGeometry } from 'three'
import { limbAt, torsoAt, torsoPoint, type LimbName } from '../../bodyProfile'
import { ARM_DIR_R, type BoneName } from '../../rig'
import type { PartContext } from '../../types'
import { chainSegments, finish, grid, seeded, smooth, type V4 } from './geo'

/** chain names created here (for the report / physics debugging) */
export const FEMALE_GARMENT_CHAINS: string[] = []

const TAU = Math.PI * 2
const tmp = { x: 0, y: 0, z: 0 }

function segOutward(a: Vector3, b: Vector3): (p: Vector3, out: Vector3) => void {
  const ab = new Vector3().subVectors(b, a)
  const l2 = ab.lengthSq() || 1
  return (p, out) => {
    const t = Math.min(1, Math.max(0, out.subVectors(p, a).dot(ab) / l2))
    out.copy(a).addScaledVector(ab, t)
    out.subVectors(p, out)
  }
}

const yAxisOut = (p: Vector3, out: Vector3) => out.set(p.x, 0, p.z - 0.01)

// ---------------------------------------------------------------------------------
// bodice (fitted, sweetheart neckline, continues as a fitted underskirt to the crotch)

export function buildBodice(ctx: PartContext, q: number): BufferGeometry {
  const prof = ctx.profile
  const top = (a: number) => {
    const s = Math.sin(a)
    return 1.335 - 0.075 * Math.pow(Math.max(s, 0), 4) - 0.03 * Math.max(-s, 0) ** 2 + 0.012 * Math.pow(Math.max(s, 0), 40)
  }
  const g = grid({
    rows: Math.round(26 * q),
    cols: Math.round(48 * q),
    closed: true,
    point(u, v, out) {
      const a = u * TAU
      const y = 0.855 + v * (top(a) - 0.855)
      const off = 0.009 + 0.004 * smooth((1.0 - y) / 0.12)
      torsoPoint(prof, y, a, off, tmp)
      out.set(tmp.x, tmp.y, tmp.z)
    },
    fab(u, v) {
      const a = u * TAU
      const y = 0.855 + v * (top(a) - 0.855)
      return [0, top(a) - y, a * 0.14, 0.3]
    },
    outward: yAxisOut,
  })
  return finish(g, ctx.rig, { bones: ['hips', 'spine', 'chest', 'upperChest', 'neck', 'shoulderL', 'shoulderR', 'upperArmL', 'upperArmR', 'upperLegL', 'upperLegR'] })
}

// ---------------------------------------------------------------------------------
// skirt panels on chains (inner ivory layer, outer asymmetrical layer, front drape)

interface PanelSpec {
  name: string
  index: number
  group: string
  /** centre angle and half width (rad) */
  ac: number
  hw: number
  y0: number
  /** hem height at the centre (built length) and the celestial hem (collapse) */
  hem: (a: number) => number
  hemCel?: (a: number) => number
  /** radial offset at height y */
  off: (y: number) => number
  kind: number
  seed: number
  bones: number
  rows: number
  cols: number
  stiffness: number
  wind: number
}

function panelPoint(ctx: PartContext, sp: PanelSpec, a: number, y: number, bow: number, out: Vector3): Vector3 {
  const r = torsoAt(ctx.profile, Math.max(y, 0.86))
  const c = Math.cos(a)
  const s = Math.sin(a)
  const off = sp.off(y) + bow
  const bulge = s > 0 ? r.front * s * s : r.back * s * s
  out.set(c * (r.hx + off), y, r.cz - s * (r.hz + off * 0.86 + bulge))
  return out
}

function buildPanel(ctx: PartContext, sp: PanelSpec): BufferGeometry {
  const rig = ctx.rig
  const hemC = sp.hem(sp.ac)
  // chain along the panel centre
  const pts: Vector3[] = []
  for (let i = 0; i <= sp.bones; i++) {
    const y = sp.y0 + ((hemC - 0.02 - sp.y0) * i) / sp.bones
    pts.push(panelPoint(ctx, sp, sp.ac, y, 0.004, new Vector3()))
  }
  const chain = rig.addChain(sp.name, 'hips', pts, {
    kind: 'cloth',
    stiffness: sp.stiffness,
    damping: 0.12,
    gravity: 1,
    wind: sp.wind,
    drag: 0.7,
    radius: 0.035,
    collide: true,
    group: sp.group,
    groupIndex: sp.index,
    supernatural: 0.25,
  })
  FEMALE_GARMENT_CHAINS.push(`${sp.name} (${sp.group}#${sp.index}, ${sp.bones} bones, stiff ${sp.stiffness}, wind ${sp.wind})`)
  const centre = new Vector3()
  const lenAt = (y: number) => sp.y0 - y
  const g = grid({
    rows: sp.rows,
    cols: sp.cols,
    point(u, v, out) {
      const w = u * 2 - 1
      const a = sp.ac + w * sp.hw
      const hem = sp.hem(a) - 0.035 * (1 - w * w)
      const y = sp.y0 + (hem - sp.y0) * v
      panelPoint(ctx, sp, a, y, 0.007 * (1 - w * w) * v, out)
    },
    fab(u, v) {
      const w = u * 2 - 1
      const a = sp.ac + w * sp.hw
      const hem = sp.hem(a) - 0.035 * (1 - w * w)
      const y = sp.y0 + (hem - sp.y0) * v
      return [sp.kind, sp.hemCel ? 9 : y - hem, a * 0.3, sp.seed]
    },
    fx(u, v) {
      if (!sp.hemCel) return [0, 0, 0, 0]
      const w = u * 2 - 1
      const a = sp.ac + w * sp.hw
      const hem = sp.hem(a) - 0.035 * (1 - w * w)
      const y = sp.y0 + (hem - sp.y0) * v
      const hc = sp.hemCel(a) - 0.035 * (1 - w * w)
      return [lenAt(y), lenAt(hc), lenAt(hem) + 0.05, 0.07] as V4
    },
    off(u, v, p, out) {
      if (!sp.hemCel) return
      const w = u * 2 - 1
      const a = sp.ac + w * sp.hw
      const hem = sp.hem(a) - 0.035 * (1 - w * w)
      const y = sp.y0 + (hem - sp.y0) * v
      panelPoint(ctx, sp, sp.ac, y, 0.004, centre)
      out.subVectors(p, centre)
    },
    outward: yAxisOut,
  })
  return finish(g, rig, { bones: ['hips'], extra: chainSegments(chain), power: 5 })
}

export function buildSkirt(ctx: PartContext, q: number): BufferGeometry[] {
  const out: BufferGeometry[] = []
  const rnd = seeded(77)
  const n = q < 0.7 ? 8 : 12
  const bones = q < 0.7 ? 4 : 5
  const rows = Math.round(18 * q)
  const cols = Math.max(4, Math.round(8 * q))
  // inner layer: ankle length, slight train at the back, slits between the panels
  for (let k = 0; k < n; k++) {
    const ac = ((k + 0.5) / n) * TAU
    out.push(
      buildPanel(ctx, {
        name: `fSkirt${k}`,
        index: k,
        group: 'fSkirt',
        ac,
        hw: (Math.PI / n) * 1.1,
        y0: 0.94,
        hem: (a) => 0.12 - 0.05 * Math.sin(a),
        off: (y) => 0.016 + (0.94 - y) * 0.24,
        kind: 0,
        seed: rnd(),
        bones,
        rows,
        cols,
        stiffness: 0.05,
        wind: 0.45,
      }),
    )
  }
  // outer asymmetrical layer: from the front-left around the left side and the back;
  // long on the left/back, rising to the knee at the front-left; lengthens when fallen
  const a0 = Math.PI / 2 + 0.3
  const a1 = TAU - 0.45
  const m = q < 0.7 ? 5 : 7
  const outerHem = (a: number) => 0.06 + 0.48 * smooth(1 - (a - a0) / 1.1) + 0.26 * smooth((a - (a1 - 0.9)) / 0.9)
  for (let k = 0; k < m; k++) {
    const ac = a0 + ((k + 0.5) / m) * (a1 - a0)
    out.push(
      buildPanel(ctx, {
        name: `fOuter${k}`,
        index: k,
        group: 'fOuter',
        ac,
        hw: ((a1 - a0) / m / 2) * 1.12,
        y0: 0.975,
        hem: (a) => outerHem(a) * 0.35 + 0.015,
        hemCel: outerHem,
        off: (y) => 0.036 + (0.975 - y) * 0.27,
        kind: 1,
        seed: rnd(),
        bones,
        rows,
        cols,
        stiffness: 0.04,
        wind: 0.7,
      }),
    )
  }
  // short draped panel on the right front (mid-thigh), long when fallen
  for (let k = 0; k < 2; k++) {
    const ac = 0.35 + k * 0.62
    out.push(
      buildPanel(ctx, {
        name: `fDrape${k}`,
        index: k,
        group: 'fDrape',
        ac,
        hw: 0.36,
        y0: 0.975,
        hem: () => 0.16,
        hemCel: (a) => 0.6 - 0.08 * Math.sin(a * 2.0),
        off: (y) => 0.034 + (0.975 - y) * 0.25,
        kind: 1,
        seed: rnd(),
        bones,
        rows,
        cols,
        stiffness: 0.05,
        wind: 0.65,
      }),
    )
  }
  return out
}

// ---------------------------------------------------------------------------------
// cape: strips on a sheet of chains hanging behind the shoulders; celestial = delicate
// scalloped cape to the knees, fallen (uChGrow) = expanded, torn, to the ground

export function buildCape(ctx: PartContext, q: number): BufferGeometry[] {
  const rig = ctx.rig
  const rnd = seeded(913)
  const S = q < 0.7 ? 6 : 9
  const bones = q < 0.7 ? 5 : 6
  const yTop = 1.34
  const yBot = 0.03
  const out: BufferGeometry[] = []
  const back = (y: number) => {
    const r = torsoAt(ctx.profile, Math.max(y, 0.86))
    return r.cz + r.hz + r.back
  }
  const zTop = back(yTop) + 0.026
  const capeAt = (u: number, v: number, o: Vector3) => {
    const y = yTop + (yBot - yTop) * v
    const halfW = 0.165 + 0.25 * smooth(v * 1.3)
    const x = u * halfW
    const curve = 0
    const z = zTop + (yTop - y) * 0.2 + curve - 0.04 * Math.abs(u) * (1 - v) * (1 - v)
    return o.set(x, y, Math.max(z, back(y) + 0.03))
  }
  for (let k = 0; k < S; k++) {
    const uc = -1 + (2 * (k + 0.5)) / S
    const hw = (1 / S) * 1.16
    const pts: Vector3[] = []
    for (let i = 0; i <= bones; i++) pts.push(capeAt(uc, i / bones, new Vector3()))
    const chain = rig.addChain(`fCape${k}`, 'upperChest', pts, {
      kind: 'cloth',
      stiffness: 0.035,
      damping: 0.1,
      gravity: 1,
      wind: 0.9,
      drag: 0.9,
      radius: 0.04,
      collide: true,
      group: 'fCape',
      groupIndex: k,
      supernatural: 0.6,
    })
    FEMALE_GARMENT_CHAINS.push(`fCape${k} (fCape#${k}, ${bones} bones, stiff 0.035, wind 0.9, supernatural 0.6)`)
    const full = yTop - yBot
    const lenC = (0.84 + 0.07 * Math.cos(uc * 1.4)) * 1.0
    const torn = full * (0.78 + rnd() * 0.22)
    const seed = rnd()
    const centre = new Vector3()
    const g = grid({
      rows: Math.round(24 * q),
      cols: Math.max(3, Math.round(6 * q)),
      point(u, v, o) {
        capeAt(uc + (u * 2 - 1) * hw, v, o)
      },
      fab(u, v) {
        const uu = uc + (u * 2 - 1) * hw
        const edge = Math.min(1 - Math.abs(uu), 1) * 0.4
        return [2, Math.min(edge + (k === 0 || k === S - 1 ? 0 : 9), 9), v * full + uu * 0.5, seed]
      },
      fx(u, v) {
        const w = Math.abs(u * 2 - 1)
        const scallop = 0.05 * w * w
        return [v * full, lenC - scallop, torn - 0.08 * w * rnd(), 0.09]
      },
      off(_u, v, p, o) {
        capeAt(uc, v, centre)
        o.subVectors(p, centre)
      },
      outward: (_p, o) => o.set(0, 0, 1),
    })
    out.push(finish(g, rig, { bones: ['upperChest', 'shoulderL', 'shoulderR'], extra: chainSegments(chain), power: 5 }))
  }
  return out
}

// ---------------------------------------------------------------------------------
// limbs: boots, gloves (fabric parts; metal plates are in accessories.ts)

export interface LimbFrame {
  a: Vector3
  b: Vector3
  d: Vector3
  len: number
  S: Vector3
  F: Vector3
}

export function limbFrame(ctx: PartContext, limb: LimbName, side: 1 | -1): LimbFrame {
  const R = ctx.rig.rest
  const sfx = side > 0 ? 'R' : 'L'
  let a: Vector3
  let b: Vector3
  if (limb === 'lowerLeg') ((a = R[`lowerLeg${sfx}` as BoneName].clone()), (b = R[`foot${sfx}` as BoneName].clone()))
  else if (limb === 'upperLeg') ((a = R[`upperLeg${sfx}` as BoneName].clone()), (b = R[`lowerLeg${sfx}` as BoneName].clone()))
  else if (limb === 'lowerArm') ((a = R[`lowerArm${sfx}` as BoneName].clone()), (b = R[`hand${sfx}` as BoneName].clone()))
  else if (limb === 'upperArm') ((a = R[`upperArm${sfx}` as BoneName].clone()), (b = R[`lowerArm${sfx}` as BoneName].clone()))
  else if (limb === 'foot') ((a = R[`foot${sfx}` as BoneName].clone()), (b = R[`toes${sfx}` as BoneName].clone()))
  else {
    a = R[`hand${sfx}` as BoneName].clone()
    b = a.clone().addScaledVector(new Vector3(ARM_DIR_R.x * side, ARM_DIR_R.y, 0), 0.09)
  }
  const d = new Vector3().subVectors(b, a)
  const len = d.length()
  d.normalize()
  const S = new Vector3().crossVectors(new Vector3(0, 0, 1), d).normalize()
  if (S.x * side < 0) S.negate()
  const F = new Vector3().crossVectors(d, S).normalize()
  if (F.z < 0) F.negate()
  return { a, b, d, len, S, F }
}

/** point on a limb surface: t along, theta around (0 = outer side, PI/2 = back) */
export function limbPoint(ctx: PartContext, fr: LimbFrame, limb: LimbName, t: number, theta: number, off: number, out: Vector3): Vector3 {
  const r = limbAt(ctx.profile, limb, Math.min(Math.max(t, 0), 1))
  out.copy(fr.a).addScaledVector(fr.d, t * fr.len)
  out.addScaledVector(fr.S, Math.cos(theta) * (r.rx + off))
  out.addScaledVector(fr.F, Math.sin(theta) * (r.rz + off))
  return out
}

function sideBones(side: 1 | -1, names: string[]): BoneName[] {
  const s = side > 0 ? 'R' : 'L'
  return names.map((n) => `${n}${s}` as BoneName)
}

export function buildBoots(ctx: PartContext, q: number): BufferGeometry[] {
  const out: BufferGeometry[] = []
  for (const side of [1, -1] as const) {
    const fr = limbFrame(ctx, 'lowerLeg', side)
    // shaft: knee-high, fitted, with a pointed front cuff
    const shaft = grid({
      rows: Math.round(18 * q),
      cols: Math.round(22 * q),
      closed: true,
      point(u, v, o) {
        const th = u * TAU
        const front = Math.max(-Math.sin(th), 0)
        const t0 = 0.1 - 0.12 * Math.pow(front, 3)
        const t = t0 + (1.02 - t0) * v
        limbPoint(ctx, fr, 'lowerLeg', t, th, 0.008 + 0.004 * (1 - v) + 0.006 * smooth((t - 0.85) / 0.17), o)
      },
      fab(u, v) {
        const th = u * TAU
        const front = Math.max(-Math.sin(th), 0)
        const t0 = 0.1 - 0.12 * Math.pow(front, 3)
        return [3, (v * (1.02 - t0)) * fr.len, th * 0.05, 0.6]
      },
      outward: segOutward(fr.a, fr.b),
    })
    out.push(finish(shaft, ctx.rig, { bones: sideBones(side, ['upperLeg', 'lowerLeg', 'foot']) }))
    // foot: ankle -> pointed toe, flat sole
    const ff = limbFrame(ctx, 'foot', side)
    const ankle = ctx.rig.rest[side > 0 ? 'footR' : 'footL'].clone().add(new Vector3(0, -0.005, 0.012))
    const toe = ctx.rig.rest[side > 0 ? 'toesR' : 'toesL'].clone().add(new Vector3(0, -0.004, -0.06))
    const axis = new Vector3().subVectors(toe, ankle)
    const L = axis.length()
    axis.normalize()
    const S = new Vector3(side, 0, 0)
    const U = new Vector3().crossVectors(S, axis).normalize()
    if (U.y < 0) U.negate()
    const foot = grid({
      rows: Math.round(16 * q),
      cols: Math.round(20 * q),
      closed: true,
      point(u, v, o) {
        const th = u * TAU
        const tip = 1 - smooth((v - 0.72) / 0.28) * 0.92
        const rx = (0.038 + 0.006 * Math.sin(v * Math.PI)) * tip
        const ry = (0.058 - 0.03 * v) * tip
        o.copy(ankle).addScaledVector(axis, v * L)
        o.addScaledVector(S, Math.cos(th) * rx)
        o.addScaledVector(U, Math.sin(th) * ry)
        if (v < 0.25) o.addScaledVector(axis, -0.02 * (1 - v / 0.25) * Math.max(-Math.sin(th), 0))
        o.y = Math.max(o.y, 0.004)
      },
      fab: () => [3, 9, 0, 0.6],
      outward: segOutward(ankle, toe),
    })
    void ff
    out.push(finish(foot, ctx.rig, { bones: sideBones(side, ['lowerLeg', 'foot', 'toes']) }))
  }
  return out
}

export function buildGloves(ctx: PartContext, q: number): BufferGeometry[] {
  const out: BufferGeometry[] = []
  for (const side of [1, -1] as const) {
    const fr = limbFrame(ctx, 'lowerArm', side)
    const arm = grid({
      rows: Math.round(14 * q),
      cols: Math.round(18 * q),
      closed: true,
      point(u, v, o) {
        const t = 0.32 + 0.7 * v
        limbPoint(ctx, fr, 'lowerArm', t, u * TAU, 0.006 + 0.005 * (1 - v), o)
      },
      fab: (u, v) => [3, v * 0.7 * fr.len, u * 0.2, 0.2],
      outward: segOutward(fr.a, fr.b),
    })
    out.push(finish(arm, ctx.rig, { bones: sideBones(side, ['upperArm', 'lowerArm', 'hand']) }))
    const hf = limbFrame(ctx, 'hand', side)
    const hand = grid({
      rows: Math.round(8 * q),
      cols: Math.round(16 * q),
      closed: true,
      point(u, v, o) {
        limbPoint(ctx, hf, 'hand', v * 0.62, u * TAU, 0.0045, o)
      },
      fab: () => [3, 9, 0, 0.2],
      outward: segOutward(hf.a, hf.b),
    })
    out.push(finish(hand, ctx.rig, { bones: sideBones(side, ['lowerArm', 'hand']) }))
  }
  return out
}

/** sash belt at the waist (pale blue with gold borders) */
export function buildSash(ctx: PartContext, q: number): BufferGeometry {
  const g = grid({
    rows: Math.round(6 * q) + 2,
    cols: Math.round(56 * q),
    closed: true,
    point(u, v, o) {
      const a = u * TAU
      const y = 0.985 + 0.06 * v - 0.02 * Math.max(Math.sin(a), 0) ** 2
      torsoPoint(ctx.profile, y, a, 0.016, tmp)
      o.set(tmp.x, tmp.y, tmp.z)
    },
    fab: (u, v) => [1, Math.min(v, 1 - v) * 0.06 + 0.008, u * TAU * 0.14, 0.9],
    outward: yAxisOut,
  })
  return finish(g, ctx.rig, { bones: ['hips', 'spine', 'chest'] })
}

import { BufferGeometry, Vector3 } from 'three'
import type { PartContext } from '../types'
import { ARM_DIR_R, PALM_NORMAL_R, THUMB_DIR_R, autoSkin, DEFAULT_SKIN_BONES, type BoneName } from '../rig'
import { limbAt, type LimbName, type TorsoRing } from '../bodyProfile'
import { ringGrid, smoothstep } from './mesh'

/** Torso (crotch .. into the skull) lofted through the profile rings (Catmull-Rom). */
function torso(ctx: PartContext, q: number): BufferGeometry {
  const prof = ctx.profile
  const rings: TorsoRing[] = prof.torso.map((r) => ({ ...r }))
  const top = rings[rings.length - 1]
  const k = ctx.gender === 'female' ? 0.86 : 1
  rings.push({ y: top.y + 0.035 * k, hx: top.hx * 0.92, hz: top.hz * 0.92, cz: top.cz + 0.004, front: 0, back: 0 })
  rings.push({ y: top.y + 0.075 * k, hx: top.hx * 0.78, hz: top.hz * 0.78, cz: top.cz + 0.008, front: 0, back: 0 })
  const per = Math.max(2, Math.round(4 * q))
  const cols = Math.max(18, Math.round(28 * q))
  const rowsData: TorsoRing[] = []
  const cr = (p0: number, p1: number, p2: number, p3: number, t: number) =>
    0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t + (-p0 + 3 * p1 - 3 * p2 + p3) * t * t * t)
  const keys: Array<keyof TorsoRing> = ['y', 'hx', 'hz', 'cz', 'front', 'back']
  for (let i = 0; i < rings.length - 1; i++) {
    const a = rings[Math.max(0, i - 1)]
    const b = rings[i]
    const c = rings[i + 1]
    const d = rings[Math.min(rings.length - 1, i + 2)]
    for (let s = 0; s < per; s++) {
      const t = s / per
      const r = {} as TorsoRing
      for (const key of keys) r[key] = cr(a[key], b[key], c[key], d[key], t)
      r.hx = Math.max(r.hx, Math.min(b.hx, c.hx) * 0.96)
      r.hz = Math.max(r.hz, Math.min(b.hz, c.hz) * 0.96)
      rowsData.push(r)
    }
  }
  rowsData.push({ ...rings[rings.length - 1] })
  const female = ctx.gender === 'female'
  return ringGrid({
    rows: rowsData.length,
    cols,
    capStart: true,
    capEnd: true,
    fn: (i, j, out) => {
      const r = rowsData[i]
      const a = (j / cols) * Math.PI * 2
      const c = Math.cos(a)
      const s = Math.sin(a)
      const bulge = s > 0 ? r.front * s * s : r.back * s * s
      // subtle anatomy within a few mm: spine groove, collarbones, pecs / bust shaping
      let off = 0
      const back = Math.max(0, -s)
      off -= 0.004 * Math.pow(back, 12) * smoothstep(1.0, 1.15, r.y) * (1 - smoothstep(1.42, 1.47, r.y))
      if (!female) off += 0.003 * Math.max(0, s) * gaussC((Math.abs(c) - 0.45) / 0.3) * gaussC((r.y - 1.33) / 0.04)
      const clav = gaussC((r.y - (female ? 1.345 : 1.437)) / 0.012) * Math.max(0, s) * smoothstep(0.1, 0.5, Math.abs(c)) * 0.003
      off += clav
      out.set(c * (r.hx + off), r.y, r.cz - s * (r.hz + bulge + off))
    },
  })
}

function gaussC(x: number): number {
  return Math.exp(-x * x)
}

interface TubeSeg {
  limb: LimbName
  from: Vector3
  to: Vector3
}

/**
 * Tube through consecutive limb segments with elliptical rings (rx along `side`,
 * rz along `fwd`), rounded caps at both ends extending `capA` / `capB` beyond.
 */
function limbTube(ctx: PartContext, segs: TubeSeg[], side: Vector3, fwd: Vector3, ringsPerSeg: number, cols: number, capA: number, capB: number, scale = 1): BufferGeometry {
  const pts: Array<{ c: Vector3; rx: number; rz: number }> = []
  const tmp = { t: 0, rx: 0, rz: 0 }
  const capRings = 4
  const first = segs[0]
  const last = segs[segs.length - 1]
  const dirA = new Vector3().subVectors(first.to, first.from).normalize()
  const dirB = new Vector3().subVectors(last.to, last.from).normalize()
  const r0 = limbAt(ctx.profile, first.limb, 0, { t: 0, rx: 0, rz: 0 })
  for (let i = 0; i < capRings; i++) {
    const u = 1 - i / capRings // 1 .. tip
    const k = Math.sqrt(Math.max(0.0, 1 - u * u)) * 0.92 + 0.08
    pts.push({ c: first.from.clone().addScaledVector(dirA, -capA * u), rx: r0.rx * k * scale, rz: r0.rz * k * scale })
  }
  for (const s of segs) {
    for (let i = 0; i < ringsPerSeg; i++) {
      const t = i / ringsPerSeg
      limbAt(ctx.profile, s.limb, t, tmp)
      pts.push({ c: s.from.clone().lerp(s.to, t), rx: tmp.rx * scale, rz: tmp.rz * scale })
    }
  }
  const r1 = limbAt(ctx.profile, last.limb, 1, { t: 0, rx: 0, rz: 0 })
  for (let i = 0; i <= capRings; i++) {
    const u = i / capRings
    const k = Math.sqrt(Math.max(0, 1 - u * u)) * 0.92 + 0.08
    pts.push({ c: last.to.clone().addScaledVector(dirB, capB * u), rx: r1.rx * k * scale, rz: r1.rz * k * scale })
  }
  return ringGrid({
    rows: pts.length,
    cols,
    capStart: true,
    capEnd: true,
    fn: (i, j, out) => {
      const p = pts[i]
      const a = (j / cols) * Math.PI * 2
      out.copy(p.c).addScaledVector(side, Math.cos(a) * p.rx).addScaledVector(fwd, Math.sin(a) * p.rz)
    },
  })
}

/** simple finger / thumb tube along joint points, rounded tip */
function fingerTube(points: Vector3[], radii: number[], side: Vector3, flat: number, cols: number, perSeg: number): BufferGeometry {
  const pts: Array<{ c: Vector3; r: number }> = []
  const dir0 = new Vector3().subVectors(points[1], points[0]).normalize()
  pts.push({ c: points[0].clone().addScaledVector(dir0, -radii[0] * 0.9), r: radii[0] * 0.55 })
  for (let s = 0; s < points.length - 1; s++) {
    for (let i = 0; i < perSeg; i++) {
      const t = i / perSeg
      const c = points[s].clone().lerp(points[s + 1], t)
      // knuckle swell at joints
      const r = radii[s] + (radii[s + 1] - radii[s]) * t
      pts.push({ c, r: r * (1 + 0.06 * Math.exp(-Math.pow(t / 0.18, 2))) })
    }
  }
  const tip = points[points.length - 1]
  const dirT = new Vector3().subVectors(tip, points[points.length - 2]).normalize()
  const rt = radii[radii.length - 1]
  for (let i = 0; i <= 4; i++) {
    const u = i / 4
    const k = Math.sqrt(Math.max(0, 1 - u * u)) * 0.9 + 0.1
    pts.push({ c: tip.clone().addScaledVector(dirT, rt * u * 0.95), r: rt * k })
  }
  const tmp = new Vector3()
  return ringGrid({
    rows: pts.length,
    cols,
    capStart: true,
    capEnd: true,
    fn: (i, j, out) => {
      const p = pts[Math.min(i, pts.length - 1)]
      const d = i < pts.length - 1 ? tmp.subVectors(pts[i + 1].c, p.c) : tmp.subVectors(p.c, pts[i - 1].c)
      d.normalize()
      const sAx = new Vector3().copy(side).addScaledVector(d, -side.dot(d)).normalize()
      const fAx = new Vector3().crossVectors(d, sAx).normalize()
      const a = (j / cols) * Math.PI * 2
      out.copy(p.c).addScaledVector(sAx, Math.cos(a) * p.r).addScaledVector(fAx, Math.sin(a) * p.r * flat)
    },
  })
}

function foot(ctx: PartContext, sideSign: number, q: number): BufferGeometry {
  const r = ctx.rig.rest
  const f = sideSign > 0 ? r.footR : r.footL
  const t = sideSign > 0 ? r.toesR : r.toesL
  const k = ctx.gender === 'female' ? 0.9 : 1
  const rows = Math.max(10, Math.round(16 * q))
  const cols = Math.max(12, Math.round(18 * q))
  const z0 = f.z + 0.06 * k
  const z1 = t.z - 0.065 * k
  return ringGrid({
    rows,
    cols,
    capStart: true,
    capEnd: true,
    fn: (i, j, out) => {
      const s = i / (rows - 1)
      const z = z0 + (z1 - z0) * s
      const end = Math.sqrt(Math.max(0, 1 - Math.pow(Math.abs(s - 0.5) * 2, 6))) * 0.85 + 0.15
      const w = (0.03 + 0.016 * smoothstep(0.1, 0.7, s) - 0.008 * smoothstep(0.8, 1.0, s)) * k * end
      const topY = (0.072 + 0.05 * Math.exp(-Math.pow((s - 0.3) / 0.22, 2)) - 0.04 * smoothstep(0.45, 0.85, s)) * k
      const yTop = Math.max(0.025 * k, topY) * (0.55 + 0.45 * end)
      const yBot = 0.004
      const yc = (yTop + yBot) * 0.5
      const hh = (yTop - yBot) * 0.5
      const a = (j / cols) * Math.PI * 2
      const c = Math.cos(a)
      let sn = Math.sin(a)
      if (sn < 0) sn = -Math.pow(-sn, 0.3)
      const x = f.x + (t.x - f.x) * s + sideSign * 0.004 * s
      out.set(x + c * w, yc + sn * hh, z)
    },
  })
}

/** body without the head: torso, arms, palms, legs, feet (DEFAULT bones) + fingers (finger bones) */
export function buildLimbGeometry(ctx: PartContext, q: number): BufferGeometry[] {
  const R = ctx.rig.rest
  const cols = Math.max(10, Math.round(16 * q))
  const out: BufferGeometry[] = []
  const main: BufferGeometry[] = [torso(ctx, q)]
  const fem = ctx.gender === 'female'
  for (const sgn of [1, -1]) {
    const S = sgn > 0 ? 'R' : 'L'
    const b = (n: string) => R[(n + S) as BoneName]
    const arm = new Vector3(ARM_DIR_R.x * sgn, ARM_DIR_R.y, 0)
    const palmN = new Vector3(PALM_NORMAL_R.x * sgn, PALM_NORMAL_R.y, 0)
    const thumb = THUMB_DIR_R.clone()
    // arm (shoulder cap .. wrist)
    main.push(
      limbTube(
        ctx,
        [
          { limb: 'upperArm', from: b('upperArm'), to: b('lowerArm') },
          { limb: 'lowerArm', from: b('lowerArm'), to: b('hand') },
        ],
        thumb,
        palmN,
        Math.max(4, Math.round(8 * q)),
        cols,
        0.05,
        0.012,
      ),
    )
    // palm
    const handEnd = b('hand').clone().addScaledVector(arm, fem ? 0.084 : 0.09)
    main.push(limbTube(ctx, [{ limb: 'hand', from: b('hand'), to: handEnd }], thumb, palmN, Math.max(4, Math.round(6 * q)), cols, 0.012, 0.01, 1))
    // legs (hip cap .. ankle)
    main.push(
      limbTube(
        ctx,
        [
          { limb: 'upperLeg', from: b('upperLeg'), to: b('lowerLeg') },
          { limb: 'lowerLeg', from: b('lowerLeg'), to: b('foot') },
        ],
        new Vector3(1, 0, 0),
        new Vector3(0, 0, -1),
        Math.max(4, Math.round(8 * q)),
        cols,
        0.07,
        0.03,
      ),
    )
    main.push(foot(ctx, sgn, q))
    // fingers
    const fs = fem ? 0.88 : 1
    const fcols = Math.max(6, Math.round(8 * q))
    const per = Math.max(2, Math.round(3 * q))
    const digits: Array<[string, number, number, number]> = [
      ['index', 0.0092, 0.03, 0.0076],
      ['middle', 0.0096, 0.032, 0.0079],
      ['ring', 0.009, 0.03, 0.0074],
      ['pinky', 0.0078, 0.024, 0.0064],
    ]
    for (const [name, r0, tipLen, r1] of digits) {
      const p1 = b(name + '1')
      const p2 = b(name + '2')
      const dir = new Vector3().subVectors(p2, p1).normalize()
      const tip = p2.clone().addScaledVector(dir, tipLen * fs).addScaledVector(palmN, 0.002)
      const mid = p2.clone().addScaledVector(palmN, 0.0008)
      const start = p1.clone().addScaledVector(dir, -0.012)
      const g = fingerTube([start, p1, mid, tip], [r0 * fs * 1.05, r0 * fs, r0 * fs * 0.9, r1 * fs], thumb, 0.86, fcols, per)
      autoSkin(g, ctx.rig, { bones: [('hand' + S) as BoneName, (name + '1' + S) as BoneName, (name + '2' + S) as BoneName], power: 8 })
      out.push(g)
    }
    {
      const t1 = b('thumb1')
      const t2 = b('thumb2')
      const dir = new Vector3().subVectors(t2, t1).normalize()
      const tip = t2.clone().addScaledVector(dir, 0.03 * fs)
      const start = t1.clone().addScaledVector(dir, -0.02).addScaledVector(palmN, -0.004)
      const g = fingerTube([start, t1, t2, tip], [0.0145 * fs, 0.0125 * fs, 0.0108 * fs, 0.0094 * fs], palmN, 0.9, fcols, per)
      autoSkin(g, ctx.rig, { bones: [('hand' + S) as BoneName, ('thumb1' + S) as BoneName, ('thumb2' + S) as BoneName], power: 8 })
      out.push(g)
    }
  }
  for (const g of main) autoSkin(g, ctx.rig, { bones: DEFAULT_SKIN_BONES })
  return [...main, ...out]
}

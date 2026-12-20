import { Vector3 } from 'three'
import { limbAt, torsoAt, torsoPoint, type LimbName } from '../../bodyProfile'
import { ARM_DIR_R, PALM_NORMAL_R, boneSegment, type BoneName } from '../../rig'
import type { PartContext } from '../../types'
import { Geo, chainWeights, hash, lerp, limbFrame, smooth, type V3, type V4 } from './geo'

/**
 * Procedural garment / hair / accessory geometry of the male Celestial Wanderer (and
 * the extra pieces of the Fallen Monarch), generated from bodyProfile volumes.
 * Returns one Geo per material.
 */
export interface MaleGeos {
  coat: Geo
  inner: Geo
  trousers: Geo
  leather: Geo
  metal: Geo
  armor: Geo
  cape: Geo
  hair: Geo
  crystal: Geo
  chains: string[]
}

const PI = Math.PI
const TAU = Math.PI * 2
const tmpP = { x: 0, y: 0, z: 0 }

export function buildMaleGeos(ctx: PartContext): MaleGeos {
  const { rig, profile } = ctx
  const q = ctx.quality
  const hi = q === 'high' || q === 'ultra'
  const lo = q === 'low'
  const out: MaleGeos = {
    coat: new Geo(), inner: new Geo(), trousers: new Geo(), leather: new Geo(), metal: new Geo(),
    armor: new Geo(), cape: new Geo(), hair: new Geo(), crystal: new Geo(), chains: [],
  }
  const tp = (y: number, a: number, off: number): V3 => {
    torsoPoint(profile, y, a, off, tmpP)
    return [tmpP.x, tmpP.y, tmpP.z]
  }
  const sideName = (n: string, s: number) => (n.slice(0, -1) + (s > 0 ? 'R' : 'L')) as BoneName
  const bi = (n: BoneName) => rig.index(n)
  const outFromAxis = (cx: number, cz: number) => (p: V3): V3 => [p[0] - cx, 0, p[2] - cz]

  // ------------------------------------------------------------------ coat surface
  const WAIST = 0.985
  const gapAt = (y: number, left: boolean): number => {
    if (y >= WAIST) {
      const chest = lerp(0.24, 0.42, smooth(WAIST, 1.12, y))
      return lerp(chest, 0.62, smooth(1.4, 1.49, y))
    }
    return 0.24 + (WAIST - y) * (left ? 0.95 : 2.1)
  }
  const hemAt = (u: number): number => {
    const b = 1 - Math.abs(u - 0.5) * 2
    const front = lerp(0.56, 0.76, u)
    const tails = Math.exp(-(((u - 0.39) / 0.075) ** 2)) + Math.exp(-(((u - 0.61) / 0.075) ** 2))
    return lerp(front, 0.37, Math.pow(smooth(0, 1, b), 0.8)) - 0.065 * tails
  }
  /** coat point (no folds); y below the waist flares */
  const coatPoint = (y: number, a: number, extra = 0): V3 => {
    if (y >= WAIST) return tp(y, a, 0.022 + extra)
    const d = WAIST - y
    const r = torsoAt(profile, WAIST)
    const hx = r.hx + 0.022 + d * 0.17 + extra
    const hz = r.hz + 0.022 + d * 0.12 + extra
    const s = Math.sin(a)
    const bulge = s < 0 ? r.back * s * s * (1 - Math.min(1, d * 1.5) * 0.5) : 0
    return [Math.cos(a) * hx, y, r.cz - s * (hz + bulge)]
  }
  const coatAngle = (u: number, y: number) => {
    const aL = PI / 2 + gapAt(y, true)
    const aR = (5 * PI) / 2 - gapAt(y, false)
    return aL + u * (aR - aL)
  }
  {
    const g = out.coat
    const upperY = [1.494, 1.486, 1.476, 1.464, 1.45, 1.432, 1.408, 1.378, 1.342, 1.3, 1.258, 1.216, 1.174, 1.132, 1.09, 1.05, 1.016, WAIST]
    const skirtRows = hi ? 18 : lo ? 10 : 14
    const cols = hi ? 60 : lo ? 34 : 46
    const rows = upperY.length - 1 + skirtRows
    const rowInfo = (i: number, u: number) => {
      if (i < upperY.length) return { y: upperY[i], s: 0 }
      const s = (i - (upperY.length - 1)) / skirtRows
      return { y: lerp(WAIST, hemAt(u), s), s }
    }
    const circAt = (y: number) => {
      let L = 0
      let prev = coatPoint(y, coatAngle(0, y))
      for (let k = 1; k <= 16; k++) {
        const p = coatPoint(y, coatAngle(k / 16, y))
        L += Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2])
        prev = p
      }
      return L
    }
    const range = g.grid(rows, cols, (i, j) => {
      const u = j / cols
      const { y, s } = rowInfo(i, u)
      const a = coatAngle(u, y)
      const fold = s > 0 ? Math.sin(a * 13 + hash(j * 0.37) * 0.8) * 0.012 * s + Math.sin(a * 5.3 + 1.7) * 0.008 * s : 0
      const p = coatPoint(y, a, fold)
      const v = i / rows
      const colLen = 1.494 - hemAt(u)
      return { p, m: [u, v, circAt(y), colLen] as V4 }
    }, { out: outFromAxis(0, 0) })
    // skin: body weights above the waist, skirt chains below
    g.skinAuto(rig, range, { sideMargin: 0.03 })
    const C = hi ? 9 : lo ? 6 : 7
    const NB = 4
    const skirtBones: number[][] = []
    for (let c = 0; c < C; c++) {
      const u = c / (C - 1)
      const pts: Vector3[] = []
      for (let k = 0; k <= NB; k++) {
        const s = k / NB
        const y = lerp(WAIST, hemAt(u), s)
        const p = coatPoint(y, coatAngle(u, y), 0.004)
        pts.push(new Vector3(p[0], p[1], p[2]))
      }
      const edge = c === 0 || c === C - 1
      const name = `coatSkirt${c}`
      const spec = rig.addChain(name, 'hips', pts, {
        kind: 'cloth', stiffness: edge ? 0.06 : 0.045, damping: 0.14, gravity: 1, wind: 0.35, drag: 0.6,
        radius: 0.035, collide: true, group: 'coatSkirt', groupIndex: c, supernatural: 0.25,
      })
      out.chains.push(`${name} (cloth, hips, ${NB} bones, stiff ${edge ? 0.06 : 0.045}, wind 0.35, group coatSkirt#${c})`)
      skirtBones.push(spec.bones.map((b) => rig.index(b)))
    }
    const nc = cols + 1
    for (let i = upperY.length - 1; i <= rows; i++) {
      for (let j = 0; j <= cols; j++) {
        const vi = range.start + i * nc + j
        const u = j / cols
        const s = (i - (upperY.length - 1)) / skirtRows
        const k = smooth(0, 0.2, s)
        if (k <= 0) continue
        const f = u * (C - 1)
        const c0 = Math.min(C - 2, Math.floor(f))
        const wu = f - c0
        const list: Array<[number, number]> = g.weights(vi).map(([b, w]) => [b, w * (1 - k)] as [number, number])
        chainWeights(skirtBones[c0], s, k * (1 - wu), list)
        chainWeights(skirtBones[c0 + 1], s, k * wu, list)
        g.setWeights(vi, list)
      }
    }
    // standing collar (celestial): around the neck, open at the front
    const ccols = hi ? 30 : 20
    const crange = g.grid(5, ccols, (i, j) => {
      const u = j / ccols
      const y = lerp(1.47, 1.585, i / 5)
      const a = PI / 2 + 0.72 + u * (TAU - 1.44)
      const r = limbAt(profile, 'neck', 0.3)
      const rr = 0.026 + (i / 5) * 0.014
      const p: V3 = [Math.cos(a) * (r.rx + rr), y, 0.006 - Math.sin(a) * (r.rz + rr)]
      return { p, m: [u, (i / 5) * 0.06 + 0.94, 0.4, 0.12] as V4 }
    }, { out: outFromAxis(0, 0.006) })
    g.skinAuto(rig, crange, { bones: ['upperChest', 'neck', 'head'] })
    // sleeves (coat): upper + lower arm, bell cuff
    for (const side of [1, -1]) {
      const rows2 = hi ? 22 : 14
      const cols2 = hi ? 22 : 14
      const ua0 = new Vector3()
      const ua1 = new Vector3()
      const la1 = new Vector3()
      boneSegment(rig, sideName('upperArmR', side), ua0, ua1)
      boneSegment(rig, sideName('lowerArmR', side), ua1.clone(), la1)
      const dir = new Vector3(ARM_DIR_R.x * side, ARM_DIR_R.y, 0).normalize()
      const fr = limbFrame(dir)
      const lenU = ua0.distanceTo(ua1)
      const lenL = ua1.distanceTo(la1)
      const total = lenU + lenL
      const start = -0.06
      const rng = g.grid(rows2, cols2, (i, j) => {
        const d = lerp(start, total + 0.005, i / rows2)
        const c = ua0.clone().addScaledVector(dir, d)
        const r = d < lenU ? limbAt(profile, 'upperArm', Math.max(0, d / lenU)) : limbAt(profile, 'lowerArm', (d - lenU) / lenL)
        const bell = smooth(total - 0.09, total, d) * 0.022
        const off = 0.017 + bell + (d < 0 ? 0.004 : 0)
        const th = (j / cols2) * TAU
        const p = c.clone().addScaledVector(fr.side, Math.cos(th) * (r.rx + off)).addScaledVector(fr.front, Math.sin(th) * (r.rz + off))
        // uv: cuff border at the wrist end
        return { p: [p.x, p.y, p.z] as V3, m: [0.5, lerp(0.55, 1, i / rows2), 0.4, 0.42 + (total - d)] as V4 }
      }, { closed: true, out: (p) => { const v = new Vector3(p[0], p[1], p[2]).sub(ua0); v.addScaledVector(dir, -v.dot(dir)); return [v.x, v.y, v.z] } })
      g.skinAuto(rig, rng, { bones: ['upperChest', sideName('shoulderR', side), sideName('upperArmR', side), sideName('lowerArmR', side), sideName('handR', side)] })
    }
  }

  // ------------------------------------------------------------------ inner tunic
  {
    const g = out.inner
    const rows = hi ? 22 : 14
    const cols = hi ? 36 : 24
    const r = g.grid(rows, cols, (i, j) => {
      const y = lerp(1.5, 0.92, i / rows)
      const a = (j / cols) * TAU
      return { p: tp(y, a, 0.008), m: [j / cols, i / rows, 0, 0] as V4 }
    }, { closed: true, out: outFromAxis(0, 0) })
    g.skinAuto(rig, r, { sideMargin: 0.03 })
    // inner collar band (pale blue) under the coat collar
    const r2 = g.grid(3, cols, (i, j) => {
      const a = (j / cols) * TAU
      const n = limbAt(profile, 'neck', 0.2)
      const y = lerp(1.49, 1.56, i / 3)
      return { p: [Math.cos(a) * (n.rx + 0.01), y, 0.006 - Math.sin(a) * (n.rz + 0.01)] as V3 }
    }, { closed: true, out: outFromAxis(0, 0.006) })
    g.skinAuto(rig, r2, { bones: ['upperChest', 'neck', 'head'] })
  }

  // ------------------------------------------------------------------ limb tube helper
  const limbTube = (g: Geo, limbs: Array<{ limb: LimbName; t0: number; t1: number }>, side: number, rows: number, cols: number, off: (d: number, total: number) => number, m: (d: number, total: number, j: number) => V4, palm = false) => {
    const segs = limbs.map((l) => {
      const a = new Vector3()
      const b = new Vector3()
      boneSegment(rig, sideName(profile.limbBones[l.limb], side), a, b)
      if (l.limb === 'hand') b.copy(a).addScaledVector(new Vector3(ARM_DIR_R.x * side, ARM_DIR_R.y, 0), 0.09)
      return { ...l, a, b, len: a.distanceTo(b) }
    })
    const lens = segs.map((s) => (s.t1 - s.t0) * s.len)
    const total = lens.reduce((x, y) => x + y, 0)
    const at = (d: number) => {
      let acc = 0
      for (let k = 0; k < segs.length; k++) {
        if (d <= acc + lens[k] || k === segs.length - 1) {
          const s = segs[k]
          const t = s.t0 + ((d - acc) / lens[k]) * (s.t1 - s.t0)
          const dir = new Vector3().subVectors(s.b, s.a).normalize()
          const c = s.a.clone().addScaledVector(dir, t * s.len)
          const r = limbAt(profile, s.limb, Math.min(1, Math.max(0, t)))
          return { c, dir, r, limb: s.limb }
        }
        acc += lens[k]
      }
      throw new Error('unreachable')
    }
    const rng = g.grid(rows, cols, (i, j) => {
      const d = (i / rows) * total
      const { c, dir, r, limb } = at(d)
      let fr = limbFrame(dir)
      if (palm && limb === 'hand') {
        const pn = new Vector3(PALM_NORMAL_R.x * side, PALM_NORMAL_R.y, 0)
        fr = { side: new Vector3(0, 0, -1), front: pn }
      }
      const o = off(d, total)
      const th = (j / cols) * TAU
      const p = c.clone().addScaledVector(fr.side, Math.cos(th) * (r.rx + o)).addScaledVector(fr.front, Math.sin(th) * (r.rz + o))
      return { p: [p.x, p.y, p.z] as V3, m: m(d, total, j) }
    }, { closed: true, out: (p) => { const { c, dir } = at(total * 0.5); const v = new Vector3(p[0], p[1], p[2]).sub(c); v.addScaledVector(dir, -v.dot(dir)); return [v.x, v.y, v.z] } })
    return rng
  }

  // ------------------------------------------------------------------ trousers
  {
    const g = out.trousers
    const cols = hi ? 32 : 20
    const pr = g.grid(hi ? 8 : 5, cols, (i, j) => {
      const y = lerp(1.0, 0.845, i / (hi ? 8 : 5))
      const a = (j / cols) * TAU
      return { p: tp(y, a, 0.011), m: [j / cols, 0, 0, 0] as V4 }
    }, { closed: true, out: outFromAxis(0, 0) })
    g.skinAuto(rig, pr, { sideMargin: 0.03 })
    for (const side of [1, -1]) {
      const r = limbTube(g, [{ limb: 'upperLeg', t0: -0.05, t1: 1 }, { limb: 'lowerLeg', t0: 0, t1: 0.72 }], side, hi ? 26 : 16, hi ? 22 : 14, () => 0.01, (_d, _t, j) => [j / (hi ? 22 : 14), 0, 0, 0])
      g.skinAuto(rig, r, { sideMargin: 0.03 })
    }
  }

  // ------------------------------------------------------------------ boots + gloves (leather)
  for (const side of [1, -1]) {
    const g = out.leather
    const shaft = limbTube(g, [{ limb: 'lowerLeg', t0: 0.4, t1: 1 }], side, hi ? 12 : 8, hi ? 22 : 14, (d, total) => 0.013 + smooth(0.03, 0, d) * 0.012 + (d / total) * 0.002, (d) => [0, d, 0, d < 0.022 ? 1 : 0])
    g.skinAuto(rig, shaft, { bones: [sideName('lowerLegR', side), sideName('footR', side), sideName('upperLegR', side)] })
    // foot shell (lofted heel -> toe)
    const fx = 0.103 * side
    const rows = hi ? 16 : 10
    const cols = hi ? 18 : 12
    const foot = g.grid(rows, cols, (i, j) => {
      const s = i / rows
      const z = lerp(0.1, -0.184, s)
      const cap = Math.pow(Math.max(0, Math.sin(PI * s)), 0.28)
      const w = (0.043 + 0.01 * smooth(0, 0.55, s)) * cap
      const h = lerp(0.128, 0.05, smooth(0.15, 0.85, s)) * (0.25 + 0.75 * cap)
      const ph = (j / cols) * TAU
      const y = h * (0.5 + 0.5 * Math.sin(ph))
      const x = fx + w * Math.cos(ph) * (1 + 0.15 * Math.max(0, -Math.sin(ph)))
      const sole = Math.sin(ph) < -0.85 ? 1 : 0
      return { p: [x, Math.max(0.004, y), z] as V3, m: [0, 0.2, 0, sole * 0.6 + (s > 0.86 ? 1 : 0)] as V4 }
    }, { out: (p) => [p[0] - fx, p[1] - 0.05, 0] })
    g.skinAuto(rig, foot, { bones: [sideName('lowerLegR', side), sideName('footR', side), sideName('toesR', side)] })
    // fingerless ornamental glove: wrist cuff + hand back
    const glove = limbTube(g, [{ limb: 'lowerArm', t0: 0.8, t1: 1 }, { limb: 'hand', t0: 0, t1: 0.62 }], side, hi ? 10 : 6, hi ? 16 : 10, (d) => 0.005 + smooth(0.035, 0, d) * 0.01, (d) => [1, d, 0, d < 0.012 ? 1 : 0], true)
    g.skinAuto(rig, glove, { bones: [sideName('lowerArmR', side), sideName('handR', side)] })
  }

  // ------------------------------------------------------------------ metal: belt, buckle, shoulder pieces, earrings, necklace
  const addTubePath = (g: Geo, pts: Vector3[], radius: (t: number) => number, cols: number, m: V4, closed = false) => {
    const n = pts.length
    return g.grid(n - 1, cols, (i, j) => {
      const p = pts[i]
      const a = pts[Math.max(0, i - 1)]
      const b = pts[Math.min(n - 1, i + 1)]
      const t = new Vector3().subVectors(b, a).normalize()
      const fr = limbFrame(t, new Vector3(0, 1, 0))
      const th = (j / cols) * TAU
      const r = radius(i / (n - 1))
      const v = p.clone().addScaledVector(fr.side, Math.cos(th) * r).addScaledVector(fr.front, Math.sin(th) * r)
      return { p: [v.x, v.y, v.z] as V3, m }
    }, { closed: true, out: closed ? undefined : undefined })
  }
  {
    const g = out.metal
    // belt: rounded band around the waist
    const bc = hi ? 64 : 40
    const belt = g.grid(6, bc, (i, j) => {
      const a = (j / bc) * TAU
      const ph = (i / 6) * PI
      const y = 1.0 + Math.cos(ph) * 0.017
      const off = 0.03 + Math.sin(ph) * 0.006
      return { p: tp(y, a, off), m: [0, 0, 0, 0] as V4 }
    }, { closed: true, out: outFromAxis(0, 0) })
    g.skinAuto(rig, belt, { bones: ['hips', 'spine', 'chest'] })
    // buckle: 8-point star medallion
    const bf = tp(1.0, PI / 2, 0.038)
    const star = g.grid(2, 16, (i, j) => {
      const a = (j / 16) * TAU
      const r = (j % 2 === 0 ? 0.034 : 0.014) * (i === 0 ? 0.02 : i === 1 ? 1 : 0.7)
      const z = bf[2] - (i === 0 ? 0.012 : i === 1 ? 0.004 : -0.002)
      return { p: [bf[0] + Math.cos(a) * r, bf[1] + Math.sin(a) * r, z] as V3, m: [0, 0, 0, 0] as V4 }
    }, { closed: true, out: () => [0, 0, -1] })
    g.skinAuto(rig, star, { bones: ['hips', 'spine'] })
    // silver shoulder pieces (2 lames)
    for (const side of [1, -1]) {
      const sh = rig.rest[sideName('upperArmR', side)]
      for (let l = 0; l < 2; l++) {
        const rx = 0.088 - l * 0.012
        const rows = hi ? 8 : 5
        const cols = hi ? 20 : 12
        const pc = new Vector3(sh.x + side * 0.012, sh.y + 0.022 - l * 0.034, sh.z)
        const rng = g.grid(rows, cols, (i, j) => {
          const ph = (i / rows) * 1.05
          const th = (j / cols) * TAU
          const tilt = 0.5 * side
          let x = Math.sin(ph) * Math.cos(th) * rx
          let y = Math.cos(ph) * 0.06
          const z = Math.sin(ph) * Math.sin(th) * 0.09
          const x2 = x * Math.cos(tilt) + y * Math.sin(tilt)
          y = -x * Math.sin(tilt) + y * Math.cos(tilt)
          x = x2
          return { p: [pc.x + x, pc.y + y, pc.z + z] as V3, m: [0, 0, 0, 1] as V4 }
        }, { closed: true, out: (p) => [p[0] - pc.x, p[1] - pc.y + 0.02, p[2] - pc.z] })
        g.skinAuto(rig, rng, { bones: ['upperChest', sideName('shoulderR', side), sideName('upperArmR', side)] })
      }
    }
    // earrings: small ring + star drop (rigid to the head)
    const hc = profile.head.center
    for (const side of [1, -1]) {
      const ex = side * (profile.head.radii[0] + 0.004)
      const ey = hc[1] - 0.05
      const ez = hc[2] + 0.012
      const ring = g.grid(6, 6, (i, j) => {
        const a = (i / 6) * TAU
        const b = (j / 6) * TAU
        const R = 0.0055
        const r = 0.0012
        return { p: [ex + Math.cos(b) * r * 0.6, ey + Math.sin(a) * (R + Math.cos(b) * r), ez + Math.cos(a) * (R + Math.cos(b) * r)] as V3, m: [0, 0, 0, 0] as V4 }
      }, { closed: true })
      g.skinRigid(bi('head'), ring)
      const drop = g.grid(2, 8, (i, j) => {
        const a = (j / 8) * TAU
        const r = (j % 2 === 0 ? 0.008 : 0.003) * (i === 1 ? 1 : 0.05)
        return { p: [ex + (i - 1) * 0.0025, ey - 0.014 + Math.sin(a) * r, ez + Math.cos(a) * r] as V3, m: [0, 0, 0, 0] as V4 }
      }, { closed: true })
      g.skinRigid(bi('head'), drop)
    }
    // necklace: V loop dipping to the pendant
    const npts: Vector3[] = []
    const NN = hi ? 48 : 28
    for (let k = 0; k <= NN; k++) {
      const a = (k / NN) * TAU
      const s = Math.max(0, Math.sin(a))
      const y = 1.468 - 0.128 * Math.pow(s, 3)
      const p = tp(y, a, 0.013 + 0.004 * s)
      npts.push(new Vector3(p[0], p[1], p[2]))
    }
    const neck = addTubePath(g, npts, () => 0.0016, 4, [0, 0, 0, 0])
    g.skinAuto(rig, neck, { bones: ['chest', 'upperChest', 'neck'] })
    // pendant: secondary chain from the necklace bottom
    const top = tp(1.34, PI / 2, 0.019)
    const pts = [new Vector3(top[0], top[1], top[2]), new Vector3(top[0], top[1] - 0.018, top[2] - 0.002), new Vector3(top[0], top[1] - 0.06, top[2] - 0.004)]
    const pspec = rig.addChain('pendant', 'upperChest', pts, { kind: 'accessory', stiffness: 0.03, damping: 0.18, gravity: 1, wind: 0.1, drag: 0.3, radius: 0.012, collide: true })
    out.chains.push('pendant (accessory, upperChest, 2 bones, stiff 0.03, damping 0.18)')
    const pb = pspec.bones.map((b) => rig.index(b))
    const bail = addTubePath(g, [pts[0], pts[1]], () => 0.0018, 4, [0, 0, 0, 0])
    for (let i = bail.start; i < bail.end; i++) g.setWeights(i, [[pb[0], 1]])
    // crystal (bipyramid) on chain bone 1
    const cg = out.crystal
    const cc = new Vector3(top[0], top[1] - 0.042, top[2] - 0.004)
    const cry = cg.grid(2, 6, (i, j) => {
      const a = (j / 6) * TAU + 0.3
      const r = i === 1 ? 0.0105 : 0.0001
      const y = i === 0 ? 0.022 : i === 1 ? 0.004 : -0.026
      return { p: [cc.x + Math.cos(a) * r, cc.y + y, cc.z + Math.sin(a) * r * 0.75] as V3, m: [0, 0, 0, 0] as V4 }
    }, { closed: true, out: () => [0, 0, -1] })
    for (let i = cry.start; i < cry.end; i++) cg.setWeights(i, [[pb[1], 1]])
    // gold cap on the crystal
    const capR = g.grid(1, 6, (i, j) => {
      const a = (j / 6) * TAU + 0.3
      const r = i === 0 ? 0.004 : 0.008
      return { p: [cc.x + Math.cos(a) * r, cc.y + 0.024 - i * 0.008, cc.z + Math.sin(a) * r * 0.75] as V3, m: [0, 0, 0, 0] as V4 }
    }, { closed: true, out: () => [0, 1, 0] })
    for (let i = capR.start; i < capR.end; i++) g.setWeights(i, [[pb[1], 1]])
    // belt chains with star charms (left hip)
    for (let c = 0; c < 2; c++) {
      const a = PI + 0.45 + c * 0.32
      const p0 = tp(0.985, a, 0.036)
      const len = 0.2 + c * 0.07
      const cp = [0, 1, 2, 3].map((k) => new Vector3(p0[0] - 0.006 * k, p0[1] - (len * k) / 3, p0[2] - 0.004 * k))
      const spec = rig.addChain(`beltChain${c}`, 'hips', cp, { kind: 'accessory', stiffness: 0.015, damping: 0.1, gravity: 1, wind: 0.15, drag: 0.4, radius: 0.012, collide: true })
      out.chains.push(`beltChain${c} (accessory, hips, 3 bones, stiff 0.015)`)
      const bones = spec.bones.map((b) => rig.index(b))
      const fine: Vector3[] = []
      for (let k = 0; k <= 24; k++) {
        const t = k / 24
        const f = t * 3
        const s = Math.min(2, Math.floor(f))
        fine.push(cp[s].clone().lerp(cp[s + 1], f - s))
      }
      const tube = addTubePath(g, fine, (t) => 0.0022 + 0.0012 * Math.abs(Math.sin(t * 60)), 4, [0, 0, 0, 0])
      for (let i = tube.start; i < tube.end; i++) {
        const t = (Math.floor((i - tube.start) / 4)) / 24
        const l: Array<[number, number]> = []
        chainWeights(bones, t, 1, l)
        g.setWeights(i, l)
      }
      const tip = cp[3]
      const charm = g.grid(2, 10, (i, j) => {
        const aa = (j / 10) * TAU
        const r = (j % 2 === 0 ? 0.017 : 0.007) * (i === 1 ? 1 : 0.05)
        return { p: [tip.x + Math.cos(aa) * r, tip.y - 0.016 + Math.sin(aa) * r, tip.z + (i - 1) * 0.003] as V3, m: [0, 0, 0, 0] as V4 }
      }, { closed: true })
      for (let i = charm.start; i < charm.end; i++) g.setWeights(i, [[bones[2], 1]])
    }
  }

  // ------------------------------------------------------------------ fallen armour (materialises with uChArmor)
  {
    const g = out.armor
    // high structured collar: two flared wings at the sides of the neck/head
    for (const side of [1, -1]) {
      const cols = hi ? 18 : 10
      const rows = hi ? 8 : 5
      const rng = g.grid(rows, cols, (i, j) => {
        const u = j / cols
        const a0 = side > 0 ? -0.45 : PI - 0.32
        const a1 = side > 0 ? 0.32 : PI + 0.45
        const a = lerp(a0, a1, u)
        const v = i / rows
        const back = Math.max(0, -Math.sin(a))
        const top = 1.69 + back * 0.04 + Math.abs(Math.sin(u * PI * 3)) * 0.03 * v
        const y = lerp(1.455, top, v)
        const r = 0.13 + v * 0.07
        return { p: [Math.cos(a) * r, y, 0.012 - Math.sin(a) * r * 0.85] as V3, m: [1, 0, 0, 0] as V4, c: [Math.cos(a) * 0.12, 1.455, 0.012 - Math.sin(a) * 0.1] as V3 }
      }, { out: (p) => [p[0], 0, p[2] - 0.012] })
      g.skinAuto(rig, rng, { bones: ['upperChest', 'neck'] })
    }
    // jagged pauldrons
    for (const side of [1, -1]) {
      const sh = rig.rest[sideName('upperArmR', side)]
      const pc = new Vector3(sh.x + side * 0.02, sh.y + 0.035, sh.z)
      const rows = hi ? 8 : 5
      const cols = hi ? 24 : 14
      const rng = g.grid(rows, cols, (i, j) => {
        const jag = i === rows ? (j % 2 === 0 ? 0.35 : 0) : 0
        const ph = (i / rows) * (1.2 + jag)
        const th = (j / cols) * TAU
        const tilt = 0.55 * side
        let x = Math.sin(ph) * Math.cos(th) * 0.112
        let y = Math.cos(ph) * 0.075
        const z = Math.sin(ph) * Math.sin(th) * 0.115
        const x2 = x * Math.cos(tilt) + y * Math.sin(tilt)
        y = -x * Math.sin(tilt) + y * Math.cos(tilt)
        x = x2
        return { p: [pc.x + x, pc.y + y, pc.z + z] as V3, m: [1, 0, 0, 0.15] as V4, c: [pc.x, pc.y - 0.02, pc.z] as V3 }
      }, { closed: true, out: (p) => [p[0] - pc.x, p[1] - pc.y + 0.03, p[2] - pc.z] })
      g.skinAuto(rig, rng, { bones: ['upperChest', sideName('shoulderR', side), sideName('upperArmR', side)] })
      // three upward spikes
      for (let k = 0; k < 3; k++) {
        const base = new Vector3(pc.x + side * (0.02 + k * 0.03), pc.y + 0.06 - k * 0.022, pc.z + (k - 1) * 0.035)
        const tipv = base.clone().add(new Vector3(side * (0.03 + k * 0.01), 0.075 - k * 0.012, (k - 1) * 0.02))
        const sp = g.grid(1, 4, (i, j) => {
          const a = (j / 4) * TAU
          const r = i === 0 ? 0.016 : 0.0005
          const c = i === 0 ? base : tipv
          return { p: [c.x + Math.cos(a) * r, c.y, c.z + Math.sin(a) * r] as V3, m: [0, 0, 0, 0.35 + k * 0.1] as V4, c: [base.x, base.y, base.z] as V3 }
        }, { closed: true, out: () => [0, 1, 0] })
        g.skinAuto(rig, sp, { bones: [sideName('shoulderR', side), sideName('upperArmR', side)] })
      }
    }
    // greaves + toe plates (black armoured boots), chest gorget plate
    for (const side of [1, -1]) {
      const a = new Vector3()
      const b = new Vector3()
      boneSegment(rig, sideName('lowerLegR', side), a, b)
      const dir = new Vector3().subVectors(b, a).normalize()
      const fr = limbFrame(dir)
      const rows = hi ? 10 : 6
      const cols = hi ? 12 : 8
      const len = a.distanceTo(b)
      const rng = g.grid(rows, cols, (i, j) => {
        const t = lerp(0.36, 0.93, i / rows) - (i === 0 ? (j % 3 === 1 ? 0.06 : 0) : 0)
        const r = limbAt(profile, 'lowerLeg', t)
        const th = lerp(PI / 2 - 1.25, PI / 2 + 1.25, j / cols)
        const o = 0.03 + (i === 0 ? 0.004 : 0)
        const c = a.clone().addScaledVector(dir, t * len)
        const p = c.clone().addScaledVector(fr.side, Math.cos(th) * (r.rx + o)).addScaledVector(fr.front, Math.sin(th) * (r.rz + o + 0.006))
        return { p: [p.x, p.y, p.z] as V3, m: [1, 0, 0, 0.5] as V4, c: [c.x, c.y, c.z - 0.06] as V3 }
      }, { out: () => [0, 0, -1] })
      g.skinAuto(rig, rng, { bones: [sideName('lowerLegR', side), sideName('footR', side)] })
      const fx = 0.103 * side
      const toe = g.grid(5, 8, (i, j) => {
        const s = lerp(0.45, 0.98, i / 5)
        const z = lerp(0.1, -0.184, s) - 0.004
        const ph = lerp(0.15, PI - 0.15, j / 8)
        const w = (0.05 + 0.008) * Math.pow(Math.max(0, Math.sin(PI * s)), 0.28)
        const h = lerp(0.128, 0.05, smooth(0.15, 0.85, s)) + 0.008
        return { p: [fx + Math.cos(ph) * w, h * (0.45 + 0.55 * Math.sin(ph)), z] as V3, m: [1, 0, 0, 0.6] as V4, c: [fx, 0.03, -0.06] as V3 }
      }, { out: () => [0, 1, 0] })
      g.skinAuto(rig, toe, { bones: [sideName('footR', side), sideName('toesR', side)] })
    }
  }

  // ------------------------------------------------------------------ capes
  {
    const g = out.cape
    const addCape = (name: string, kind: number, aMin: number, aMax: number, yTop: number, hem: (u: number) => number, nChains: number, flare: number, grow: boolean, stiffness: number) => {
      const rows = hi ? 20 : 12
      const cols = hi ? 24 : 14
      const pt = (u: number, v: number): V3 => {
        const a = lerp(aMin, aMax, u)
        const y = lerp(yTop, hem(u), v)
        const p = coatPoint(Math.min(y, 1.44), a, 0.028 + flare * v + (y > 1.44 ? 0 : 0))
        const lift = y > 1.44 ? (y - 1.44) : 0
        return [p[0] * (1 - lift * 2), y, p[2] * (1 - lift * 2)]
      }
      const rng = g.grid(rows, cols, (i, j) => {
        const u = j / cols
        const v = i / rows
        const p = pt(u, v)
        const fold = Math.sin(u * 22 + hash(j) * 0.5) * 0.01 * v
        const a = lerp(aMin, aMax, u)
        const pp: V3 = [p[0] + Math.cos(a) * fold, p[1], p[2] - Math.sin(a) * fold]
        return { p: pp, m: [u, v, 0, kind] as V4, c: grow ? pt(u, 0) : pp }
      }, { out: (p) => [p[0], 0, p[2]] })
      const NB = 4
      const bones: number[][] = []
      for (let c = 0; c < nChains; c++) {
        const u = c / (nChains - 1)
        const pts = [0, 1, 2, 3, 4].map((k) => { const p = pt(u, k / NB); return new Vector3(p[0], p[1], p[2]) })
        const spec = rig.addChain(`${name}${c}`, 'upperChest', pts, {
          kind: 'cloth', stiffness, damping: 0.12, gravity: 1, wind: 0.8, drag: 0.8, radius: 0.04, collide: true, group: name, groupIndex: c, supernatural: 0.6,
        })
        out.chains.push(`${name}${c} (cloth, upperChest, ${NB} bones, stiff ${stiffness}, wind 0.8, group ${name}#${c})`)
        bones.push(spec.bones.map((b) => rig.index(b)))
      }
      g.skinAuto(rig, rng, { bones: ['upperChest', 'chest', 'neck'] })
      const nc = cols + 1
      for (let i = 0; i <= rows; i++) {
        for (let j = 0; j <= cols; j++) {
          const vi = rng.start + i * nc + j
          const v = i / rows
          const k = smooth(0, 0.12, v)
          if (k <= 0) continue
          const f = (j / cols) * (nChains - 1)
          const c0 = Math.min(nChains - 2, Math.floor(f))
          const wu = f - c0
          const list: Array<[number, number]> = g.weights(vi).map(([b, w]) => [b, w * (1 - k)] as [number, number])
          chainWeights(bones[c0], v, k * (1 - wu), list)
          chainWeights(bones[c0 + 1], v, k * wu, list)
          g.setWeights(vi, list)
        }
      }
    }
    // celestial half-cape over the left shoulder / back-left
    addCape('halfCape', 1, PI + 0.05, (3 * PI) / 2 + 0.3, 1.452, (u) => lerp(1.02, 0.84, u), 3, 0.03, false, 0.045)
    // fallen royal cape: grows from the shoulder line (uChGrow), torn hem
    addCape('cape', 0, PI - 0.25, TAU + 0.25, 1.462, (u) => 0.26 + Math.abs(u - 0.5) * 0.12, hi ? 6 : 4, 0.07, true, 0.035)
  }

  // ------------------------------------------------------------------ hair
  buildHair(ctx, out)
  return out
}

function buildHair(ctx: PartContext, out: MaleGeos): void {
  const { rig, profile } = ctx
  const hi = ctx.quality === 'high' || ctx.quality === 'ultra'
  const lo = ctx.quality === 'low'
  const g = out.hair
  const C = profile.head.center
  const R = profile.head.radii
  const head = rig.index('head')
  const scalp = (th: number, ph: number, off: number): Vector3 =>
    new Vector3(C[0] + Math.sin(ph) * Math.cos(th) * (R[0] + off), C[1] + Math.cos(ph) * (R[1] + off), C[2] - Math.sin(ph) * Math.sin(th) * (R[2] + off))
  // cap
  {
    const cols = hi ? 40 : 24
    const rows = hi ? 14 : 8
    const phMax = (th: number) => 1.62 - 0.66 * Math.sin(th) + 0.12 * Math.cos(2 * th)
    const rng = g.grid(rows, cols, (i, j) => {
      const th = (j / cols) * TAU
      const ph = Math.max(0.02, (i / rows) * phMax(th))
      const p = scalp(th, ph, 0.007 - 0.003 * (i / rows))
      return { p: [p.x, p.y, p.z], m: [j / cols, -1, 0.14 * (i / rows), 1] }
    }, { closed: true, out: (p) => [p[0] - C[0], p[1] - C[1], p[2] - C[2]] })
    g.skinRigid(head, rng)
  }
  const tmp = { x: 0, y: 0, z: 0 }
  // guide paths
  interface Guide { th0: number; ph0: number; th1: number; ph1: number; vis: number; full: number; fwd: number; group?: string; gi?: number }
  const guides: Guide[] = []
  const nBack = hi ? 7 : lo ? 4 : 5
  for (let k = 0; k < nBack; k++) {
    const f = k / (nBack - 1) - 0.5
    guides.push({ th0: (3 * PI) / 2 + f * 0.9, ph0: 0.3, th1: (3 * PI) / 2 + f * 2.0, ph1: 1.9, vis: 0.12 - Math.abs(f) * 0.03, full: 0.5 - Math.abs(f) * 0.1, fwd: 0, group: 'hairBack', gi: k })
  }
  for (const s of [1, -1]) {
    const side = s > 0 ? 0 : PI
    guides.push({ th0: side + s * 0.25 - s * 0.0, ph0: 0.45, th1: side - s * 0.42, ph1: 1.72, vis: 0.09, full: 0.42, fwd: 0 })
    guides.push({ th0: PI / 2 - s * 0.25, ph0: 0.35, th1: PI / 2 - s * 1.1, ph1: 1.38, vis: 0.075, full: 0.36, fwd: 0.6 })
    if (!lo) guides.push({ th0: PI / 2 - s * 0.55, ph0: 0.45, th1: side + s * 0.3, ph1: 1.55, vis: 0.08, full: 0.4, fwd: 0.6 })
    if (hi) guides.push({ th0: PI / 2 - s * 0.05, ph0: 0.3, th1: PI / 2 - s * 0.85, ph1: 1.1, vis: 0.1, full: 0.34, fwd: 0.4 })
  }
  const perGuide = hi ? 3 : 2
  let lockId = 0
  const rings = hi ? 20 : 14
  const sides = 5
  guides.forEach((gd, gIndex) => {
    // scalp path
    const path: Vector3[] = []
    const NS = 8
    for (let k = 0; k <= NS; k++) {
      const t = k / NS
      path.push(scalp(lerp(gd.th0, gd.th1, t), lerp(gd.ph0, gd.ph1, t), 0.012))
    }
    let scalpLen = 0
    for (let k = 1; k < path.length; k++) scalpLen += path[k].distanceTo(path[k - 1])
    // free fall part
    const step = 0.02
    const nFree = Math.ceil(gd.full / step)
    const dir = new Vector3().subVectors(path[NS], path[NS - 1]).normalize()
    const p = path[NS].clone()
    const down = new Vector3(0, -1, 0)
    for (let k = 0; k < nFree; k++) {
      const outward = new Vector3(p.x - C[0], 0, p.z - C[2]).normalize().multiplyScalar(0.25)
      const fwd = new Vector3(0, 0, -0.35 * gd.fwd)
      const target = down.clone().add(outward).add(fwd).normalize()
      dir.lerp(target, 0.22).normalize()
      p.addScaledVector(dir, step)
      // push out of the body (neck / shoulders / back incl. coat and cape)
      if (p.y < 1.56) {
        const r = torsoAt(profile, p.y)
        const a = Math.atan2(-(p.z - r.cz), p.x)
        const backness = Math.max(0, -Math.sin(a))
        const clear = lerp(0.03 + 0.05 * backness, 0.025, smooth(1.42, 1.5, p.y))
        torsoPoint(profile, p.y, a, clear, tmp)
        const need = Math.hypot(tmp.x, tmp.z - r.cz)
        const have = Math.hypot(p.x, p.z - r.cz)
        if (have < need) {
          p.x = tmp.x
          p.z = tmp.z
        }
      }
      path.push(p.clone())
    }
    const freeLen = nFree * step
    const total = scalpLen + freeLen
    const visFrac = (scalpLen + gd.vis) / total
    // chain along the free part
    const NB = gd.full > 0.4 ? 5 : 4
    const cpts: Vector3[] = []
    for (let k = 0; k <= NB; k++) {
      const idx = Math.min(path.length - 1, NS + Math.round((k / NB) * nFree))
      cpts.push(path[idx].clone())
    }
    const name = `hair${gIndex}`
    const spec = rig.addChain(name, 'head', cpts, {
      kind: 'hair', stiffness: 0.08, damping: 0.12, gravity: 1, wind: 0.6, drag: 0.5, radius: 0.016, collide: true,
      group: gd.group, groupIndex: gd.gi, supernatural: 1,
    })
    out.chains.push(`${name} (hair, head, ${NB} bones, stiff 0.08, wind 0.6${gd.group ? `, group ${gd.group}#${gd.gi}` : ''})`)
    const bones = spec.bones.map((b) => rig.index(b))
    // arc-length table
    const arc: number[] = [0]
    for (let k = 1; k < path.length; k++) arc.push(arc[k - 1] + path[k].distanceTo(path[k - 1]))
    const sample = (s: number, o: Vector3, t: Vector3) => {
      const d = s * total
      let k = 1
      while (k < arc.length - 1 && arc[k] < d) k++
      const f = (d - arc[k - 1]) / Math.max(1e-6, arc[k] - arc[k - 1])
      o.copy(path[k - 1]).lerp(path[k], Math.min(1, Math.max(0, f)))
      t.subVectors(path[k], path[k - 1]).normalize()
    }
    for (let l = 0; l < perGuide; l++) {
      const lat = (l - (perGuide - 1) / 2) * 0.022 + (hash(lockId * 3.1) - 0.5) * 0.008
      const layer = 0.002 + (l % 2) * 0.007 + hash(lockId * 1.7) * 0.004
      const lenK = 0.86 + hash(lockId * 5.3) * 0.18
      const w0 = 0.026 + hash(lockId * 2.2) * 0.01
      const id = hash(lockId * 9.7)
      const start = g.count
      const c = new Vector3()
      const t = new Vector3()
      for (let i = 0; i <= rings; i++) {
        const s = (i / rings) * lenK
        sample(s, c, t)
        const nrm = new Vector3(c.x - C[0], (c.y - C[1]) * 0.4, c.z - C[2])
        nrm.addScaledVector(t, -nrm.dot(t)).normalize()
        const bin = new Vector3().crossVectors(t, nrm).normalize()
        const centre = c.clone().addScaledVector(bin, lat).addScaledVector(nrm, layer)
        const taper = 1 - smooth(0.7, 1, s / lenK) * 0.85
        const w = w0 * (0.7 + 0.3 * Math.sin(PI * Math.min(1, (s / lenK) * 2.5))) * taper
        const th = w * 0.3
        // gentle wave so locks separate
        const wave = Math.sin(s * 22 + id * 6) * 0.004 * smooth(0.2, 0.5, s)
        centre.addScaledVector(bin, wave)
        for (let j = 0; j < sides; j++) {
          const a = (j / sides) * TAU
          const v = centre.clone().addScaledVector(bin, Math.cos(a) * w).addScaledVector(nrm, Math.sin(a) * th)
          g.vert({ p: [v.x, v.y, v.z], m: [j / sides, id, s, visFrac * lenK > s ? visFrac / lenK : visFrac / lenK], c: [centre.x, centre.y, centre.z] })
        }
        // skin weights
        const dAbs = s * total
        for (let j = 0; j < sides; j++) {
          const vi = start + i * sides + j
          if (dAbs <= scalpLen) g.setWeights(vi, [[head, 1]])
          else {
            const fs = (dAbs - scalpLen) / freeLen
            const k = smooth(0, 0.12, fs)
            const list: Array<[number, number]> = [[head, 1 - k]]
            chainWeights(bones, fs, k, list)
            g.setWeights(vi, list)
          }
        }
      }
      // fix aM.z to be normalised to THIS lock's full length (t / lenK) and the visible fraction
      for (let i = 0; i <= rings; i++) {
        for (let j = 0; j < sides; j++) {
          const vi = start + i * sides + j
          g.m[vi * 4 + 2] = i / rings
          g.m[vi * 4 + 3] = Math.min(1, visFrac / lenK)
        }
      }
      for (let i = 0; i < rings; i++) {
        for (let j = 0; j < sides; j++) {
          const a = start + i * sides + j
          const b = start + (i + 1) * sides + j
          const cc = start + i * sides + ((j + 1) % sides)
          const d = start + (i + 1) * sides + ((j + 1) % sides)
          g.tri(a, b, cc)
          g.tri(b, d, cc)
        }
      }
      lockId++
    }
  })
}

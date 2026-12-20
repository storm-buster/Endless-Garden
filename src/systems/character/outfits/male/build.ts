import { Vector3 } from 'three'
import { limbAt, torsoAt, torsoPoint, type LimbName } from '../../bodyProfile'
import { ARM_DIR_R, PALM_NORMAL_R, boneSegment, type BoneName } from '../../rig'
import type { PartContext } from '../../types'
import { Geo, chainWeights, hash, lerp, limbFrame, smooth, type V3, type V4 } from './geo'
import { buildMaleHair } from './hair'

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
  /** white high stand-up collar (teal inner trim, gold border) */
  collar: Geo
  /** teal gems (brooch, earring drop, coat flowers) */
  gem: Geo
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
    armor: new Geo(), cape: new Geo(), hair: new Geo(), crystal: new Geo(), collar: new Geo(), gem: new Geo(), chains: [],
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
    // high stand-up collar (own material): around the neck, narrow V opening at the front,
    // higher at the back / sides, slight outward flare; m = (u, v up, height, dist from the front edge)
    {
      const cg = out.collar
      const ccols = hi ? 44 : lo ? 22 : 32
      const crows = hi ? 8 : 5
      const gap = 0.17
      const nk = limbAt(profile, 'neck', 0.3)
      const crange = cg.grid(crows, ccols, (i, j) => {
        const u = j / ccols
        const a = PI / 2 + gap + u * (TAU - 2 * gap)
        const front = Math.max(0, Math.sin(a))
        const v = i / crows
        const topY = lerp(1.602, 1.556, Math.pow(front, 1.6))
        const y = lerp(1.468, topY, v)
        const rr = 0.013 + v * 0.01 + front * 0.004
        const circ = (TAU - 2 * gap) * (nk.rx + rr)
        const p: V3 = [Math.cos(a) * (nk.rx + rr), y, 0.006 - Math.sin(a) * (nk.rz + rr)]
        return { p, m: [u, v, topY - 1.468, Math.min(u, 1 - u) * circ] as V4 }
      }, { out: outFromAxis(0, 0.006) })
      cg.skinAuto(rig, crange, { bones: ['upperChest', 'neck'] })
    }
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
    // KAIEN earring (LEFT ear, -X): gold four-petal stud on the lobe (rigid to the head) +
    // link + hanging turquoise drop on a 2-bone accessory chain (tiny secondary swing).
    // Lobe: bodyProfile head ellipsoid side at eye level - 0.035 m (head.ts ear lobe ~ y 1.635).
    {
      const hc = profile.head.center
      const eyeY = rig.rest.eyeL.y
      const lobe = new Vector3(-(profile.head.radii[0] + 0.0045), eyeY - 0.035, hc[2] + 0.007)
      const outX = new Vector3(-1, 0, 0)
      const st = flower(g, lobe, outX, new Vector3(0, 1, 0), 0.0058, 0.0016, [0, 0, 0, 2], 24)
      g.skinRigid(bi('head'), st)
      const stB = flower(g, lobe.clone().addScaledVector(outX, -0.0004), outX.clone().negate(), new Vector3(0, 1, 0), 0.0045, 0.0008, [0, 0, 0, 2], 16)
      g.skinRigid(bi('head'), stB)
      const gm = out.gem
      const stud = gemShape(gm, lobe.clone().addScaledVector(outX, 0.0016), outX, 0.0016, 0.0012, 0)
      gm.skinRigid(bi('head'), stud)
      const p0 = lobe.clone().add(new Vector3(-0.0012, -0.0052, 0))
      const p1 = p0.clone().add(new Vector3(0, -0.0065, 0))
      const p2 = p1.clone().add(new Vector3(0, -0.02, 0))
      const espec = rig.addChain('earringL', 'head', [p0, p1, p2], { kind: 'accessory', stiffness: 0.05, damping: 0.2, gravity: 1, wind: 0.12, drag: 0.3, radius: 0.004, collide: false })
      out.chains.push('earringL (accessory, head, 2 bones, stiff 0.05, damping 0.2, no collide)')
      const eb = espec.bones.map((b) => rig.index(b))
      const link = addTubePath(g, [lobe.clone().add(new Vector3(-0.0012, -0.003, 0)), p0, p1], () => 0.0009, 4, [0, 0, 0, 2])
      for (let i = link.start; i < link.end; i++) g.setWeights(i, [[eb[0], 1]])
      const capC = p1.clone().add(new Vector3(0, -0.0006, 0))
      const cap = g.grid(1, 6, (i, j) => {
        const a = (j / 6) * TAU
        const r = i === 0 ? 0.0012 : 0.0028
        return { p: [capC.x + Math.cos(a) * r, capC.y - i * 0.0026, capC.z + Math.sin(a) * r] as V3, m: [0, 0, 0, 2] as V4 }
      }, { closed: true, out: () => [0, 1, 0] })
      for (let i = cap.start; i < cap.end; i++) g.setWeights(i, [[eb[1], 1]])
      const drop = gemShape(gm, p1.clone().add(new Vector3(0, -0.0085, 0)), new Vector3(0, 1, 0), 0.0034, 0.0058, 0.0125, 6)
      for (let i = drop.start; i < drop.end; i++) gm.setWeights(i, [[eb[1], 1]])
    }
    // collar brooch: golden four-petal flower with a teal gem at the collar front
    {
      const bc = new Vector3(0, 1.488, 0.006 - (limbAt(profile, 'neck', 0.3).rz + 0.03))
      const fwd = new Vector3(0, 0.25, -1).normalize()
      const br = flower(g, bc, fwd, new Vector3(0, 1, 0), 0.016, 0.0035, [0, 0, 0, 0])
      g.skinAuto(rig, br, { bones: ['upperChest', 'neck'] })
      const gm = out.gem
      const gr = gemShape(gm, bc.clone().addScaledVector(fwd, 0.0028), fwd, 0.0042, 0.0032, 0)
      gm.skinAuto(rig, gr, { bones: ['upperChest', 'neck'] })
      // matching small floral gems on the coat front (chest, near the front edges)
      for (const s of [1, -1]) {
        const y = 1.355
        const a = s > 0 ? (5 * PI) / 2 - gapAt(y, false) - 0.14 : PI / 2 + gapAt(y, true) + 0.14
        const cp = coatPoint(y, a, 0.003)
        const c0 = new Vector3(cp[0], cp[1], cp[2])
        const n = new Vector3(Math.cos(a), 0.05, -Math.sin(a)).normalize()
        const fl = flower(g, c0, n, new Vector3(0, 1, 0), 0.0095, 0.0022, [0, 0, 0, 0], 24)
        g.skinAuto(rig, fl, { bones: ['chest', 'upperChest'] })
        const ge = gemShape(gm, c0.clone().addScaledVector(n, 0.0018), n, 0.0026, 0.002, 0)
        gm.skinAuto(rig, ge, { bones: ['chest', 'upperChest'] })
      }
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
  buildMaleHair(ctx, out.hair, out.chains)
  return out
}

/**
 * Four-petal (pointed quatrefoil) domed gold flower facing `nrm`; petals along `up` / side.
 * Rigid weights are set by the caller.
 */
function flower(g: Geo, c: Vector3, nrm: Vector3, up: Vector3, R: number, depth: number, m: V4, cols = 32): { start: number; end: number } {
  const side = new Vector3().crossVectors(up, nrm).normalize()
  const u2 = new Vector3().crossVectors(nrm, side).normalize()
  const rows = 5
  return g.grid(rows, cols, (i, j) => {
    const th = (j / cols) * TAU
    const ax = 1 - Math.abs(Math.sin(2 * th))
    const rr = R * (0.26 + 0.74 * Math.pow(ax, 0.9))
    const s = i / rows
    const rad = rr * s
    const dome = depth * (1 - s * s) + depth * 0.6 * (1 - s) * s * Math.pow(ax, 4)
    const p = c.clone().addScaledVector(side, Math.cos(th) * rad).addScaledVector(u2, Math.sin(th) * rad).addScaledVector(nrm, dome)
    return { p: [p.x, p.y, p.z] as V3, m }
  }, { closed: true, out: () => [nrm.x, nrm.y, nrm.z] })
}

/** small faceted gem: dome (bipyramid when `bottom` > 0) around `axis` */
function gemShape(g: Geo, c: Vector3, axis: Vector3, r: number, top: number, bottom: number, sidesN = 8): { start: number; end: number } {
  const fr = limbFrame(axis.clone().normalize())
  const rows = bottom > 0 ? 3 : 2
  return g.grid(rows, sidesN, (i, j) => {
    const a = (j / sidesN) * TAU + 0.2
    let rad = 0
    let h = 0
    if (bottom > 0) {
      rad = i === 0 || i === 3 ? 0.00005 : i === 1 ? r * 0.75 : r
      h = i === 0 ? top : i === 1 ? top * 0.45 : i === 2 ? 0 : -bottom
    } else {
      rad = i === 0 ? r : i === 1 ? r * 0.62 : 0.00005
      h = i === 0 ? 0 : i === 1 ? top * 0.75 : top
    }
    const p = c.clone().addScaledVector(axis, h).addScaledVector(fr.side, Math.cos(a) * rad).addScaledVector(fr.front, Math.sin(a) * rad)
    return { p: [p.x, p.y, p.z] as V3, m: [0, 0, 0, 0] as V4 }
  }, { closed: true, out: (p) => [p[0] - c.x, p[1] - c.y, p[2] - c.z] })
}


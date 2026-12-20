import { Vector3 } from 'three'
import { torsoAt, torsoPoint } from '../../bodyProfile'
import type { PartContext } from '../../types'
import { Geo, chainWeights, hash, lerp, smooth, type V3 } from './geo'

/**
 * KAIEN hair (Phase 4): thick, layered, messy burgundy hair built from tapered lock
 * ribbons (lens / cupped cross-section with thickness) in three layers over a dark scalp
 * cap: inner nape / under locks, mid coverage locks flowing from the crown whorl, outer
 * volume locks with flicked tips, a layered fringe of separate tapered locks (eyes stay
 * visible between them), face-framing side locks (left side tucked behind the ear so the
 * earring shows) and ONE thin golden strand from the parting down the LEFT (-X) cheek.
 *
 * Every lock is generated at its FALLEN length; aM.w = celestial visible fraction (the
 * vertex shader collapses the rest, uChGrow reveals it). aH.xyz = fallen silhouette push
 * (untamed flare, scaled by uChGrow), aH.w = layer 0..1 (+2 = golden strand).
 * Scalp part rigid on the head, free part skinned to per-group secondary chains.
 */
const PI = Math.PI
const TAU = PI * 2
const D = PI / 180

interface Lock {
  /** root and scalp exit (azimuth deg: 0 +X, 90 front, 180 -X, 270 back; polar deg from the top) */
  r: [number, number]
  e: [number, number]
  /** radial lift of the scalp part (volume, m) */
  lift: number
  /** free length (celestial) / extra fallen length (m) */
  len: number
  grow: number
  /** target direction of the free part */
  dir: V3
  bend?: number
  /** tip flick (last 45 % of the celestial length) */
  flick?: V3
  fk?: number
  /** half width (m), thickness ratio */
  w: number
  th?: number
  layer: number
  twist?: number
  chain: string | null
  wild?: V3
  margin?: number
  gold?: boolean
  /** explicit control points of the free part (golden strand) */
  path?: V3[]
  dup?: boolean
}

interface ChainCfg {
  stiffness: number
  wind: number
  radius: number
  gravity: number
  group?: string
}

const chainCfg = (key: string): ChainCfg => {
  if (key.startsWith('hairBack')) return { stiffness: 0.08, wind: 0.6, radius: 0.016, gravity: 1, group: 'hairBack' }
  if (key.startsWith('hairSide')) return { stiffness: 0.09, wind: 0.6, radius: 0.014, gravity: 1 }
  if (key.startsWith('hairFringe')) return { stiffness: 0.16, wind: 0.35, radius: 0.01, gravity: 0.8 }
  if (key === 'hairGold') return { stiffness: 0.12, wind: 0.5, radius: 0.006, gravity: 0.9 }
  return { stiffness: 0.22, wind: 0.35, radius: 0.01, gravity: 0.7 }
}

function lockList(hi: boolean, lo: boolean): Lock[] {
  const L: Lock[] = []
  const outAt = (thDeg: number): V3 => [Math.cos(thDeg * D), 0, -Math.sin(thDeg * D)]
  // ---- back: outer layer (own chains, sheet), inner layer between them, nape under-layer
  const nBo = hi ? 6 : lo ? 4 : 5
  for (let k = 0; k < nBo; k++) {
    const f = k / (nBo - 1) - 0.5
    const the = 270 + f * 150
    const o = outAt(the)
    const mid = 1 - Math.abs(f) * 2
    L.push({
      r: [270 + f * 70, 22 + Math.abs(f) * 12], e: [the, 106 + mid * 8], lift: 0.03 - Math.abs(f) * 0.008,
      len: 0.095 + mid * 0.025, grow: 0.17, dir: [o[0] * 0.3, -1, o[2] * 0.3 + 0.12], bend: 0.18,
      flick: [o[0] * 0.8, 0.45, o[2] * 0.8 + 0.3], fk: 0.22, w: 0.022, layer: 1, twist: (hash(k * 3.3) - 0.5) * 1.2,
      chain: `hairBack${k}`, wild: [o[0] * 0.05, 0.005, o[2] * 0.05 + 0.02],
    })
  }
  if (!lo) {
    for (let k = 0; k < nBo - 1; k++) {
      const f = (k + 0.5) / (nBo - 1) - 0.5
      const the = 270 + f * 150
      const o = outAt(the)
      const mid = 1 - Math.abs(f) * 2
      L.push({
        r: [270 + f * 60, 30], e: [the, 112 + mid * 6], lift: 0.018, len: 0.085 + mid * 0.02, grow: 0.15,
        dir: [o[0] * 0.2, -1, o[2] * 0.2 + 0.1], bend: 0.2, flick: [o[0] * 0.7, 0.3, o[2] * 0.7 + 0.25], fk: 0.18,
        w: 0.02, layer: 0.5, twist: (hash(k * 7.1) - 0.5) * 0.8, chain: `hairBack${k + (f > 0 ? 1 : 0)}`, wild: [o[0] * 0.04, 0, o[2] * 0.04 + 0.02],
      })
    }
  }
  const nNape = hi ? 4 : lo ? 2 : 3
  for (let k = 0; k < nNape; k++) {
    const f = k / (nNape - 1) - 0.5
    const the = 270 + f * 100
    L.push({
      r: [the, 72], e: [the, 120], lift: 0.009, len: 0.07, grow: 0.12, dir: [0, -1, 0.1], bend: 0.2, w: 0.024, layer: 0,
      chain: `hairBack${Math.round((f + 0.5) * (nBo - 1))}`, wild: [0, 0, 0.02],
    })
  }
  // ---- sides: right (+X) covers the ear, left (-X) tucked behind the ear
  L.push({ r: [25, 30], e: [6, 84], lift: 0.024, len: 0.085, grow: 0.12, dir: [0.3, -1, 0.02], flick: [0.9, 0.35, 0.1], fk: 0.2, w: 0.018, layer: 1, twist: 0.5, chain: 'hairSideR0', wild: [0.05, 0.01, 0], dup: hi })
  L.push({ r: [50, 34], e: [28, 80], lift: 0.02, len: 0.072, grow: 0.1, dir: [0.12, -1, -0.22], flick: [0.5, 0.2, -0.6], fk: 0.15, w: 0.015, layer: 0.8, twist: -0.4, chain: 'hairSideR1', wild: [0.03, 0, -0.01] })
  L.push({ r: [345, 32], e: [335, 92], lift: 0.022, len: 0.09, grow: 0.14, dir: [0.25, -1, 0.25], flick: [0.7, 0.4, 0.5], fk: 0.22, w: 0.019, layer: 0.9, twist: 0.6, chain: 'hairSideR0', wild: [0.05, 0, 0.03], dup: !lo })
  L.push({ r: [200, 28], e: [208, 92], lift: 0.022, len: 0.085, grow: 0.13, dir: [-0.28, -1, 0.3], flick: [-0.7, 0.4, 0.4], fk: 0.2, w: 0.018, layer: 1, twist: -0.5, chain: 'hairSideL0', wild: [-0.05, 0, 0.02], dup: hi })
  L.push({ r: [215, 30], e: [228, 98], lift: 0.022, len: 0.09, grow: 0.14, dir: [-0.22, -1, 0.35], flick: [-0.6, 0.35, 0.6], fk: 0.2, w: 0.019, layer: 0.9, twist: 0.4, chain: 'hairSideL1', wild: [-0.04, 0, 0.04] })
  L.push({ r: [150, 34], e: [186, 72], lift: 0.024, len: 0.06, grow: 0.08, dir: [-0.25, -0.75, 0.75], flick: [-0.6, 0.45, 0.6], fk: 0.2, w: 0.017, layer: 1, chain: 'hairSideL0', wild: [-0.04, 0.01, 0.02] })
  // ---- fringe: separate tapered locks; centre lock falls between the eyes
  const fr = (r: [number, number], e: [number, number], len: number, dir: V3, flick: V3, w: number, layer: number, chain: string, lift = 0.02, grow = 0.012): void => {
    L.push({ r, e, lift, len, grow, dir, bend: 0.25, flick, fk: 0.13, w, layer, twist: (hash(r[0]) - 0.5) * 0.6, chain, margin: 0.007, wild: [dir[0] * 0.02, 0.012, -0.006] })
  }
  fr([100, 12], [91, 52], 0.085, [0.04, -1, -0.12], [0.15, -0.6, -0.5], 0.012, 1, 'hairFringeC')
  fr([108, 16], [80, 50], 0.058, [0.25, -1, -0.12], [0.5, -0.5, -0.4], 0.014, 1, 'hairFringeR')
  fr([96, 22], [64, 54], 0.06, [0.45, -1, -0.1], [0.8, -0.2, -0.3], 0.013, 0.9, 'hairFringeR', 0.022, 0.015)
  fr([82, 28], [44, 62], 0.085, [0.2, -1, -0.25], [0.6, 0.1, -0.5], 0.014, 0.9, 'hairFringeR', 0.022, 0.04)
  fr([124, 16], [110, 52], 0.045, [-0.15, -1, -0.15], [-0.5, -0.3, -0.5], 0.012, 0.9, 'hairFringeL')
  fr([132, 22], [140, 60], 0.07, [-0.35, -1, -0.15], [-0.7, 0.1, -0.4], 0.014, 1, 'hairFringeL', 0.022, 0.03)
  if (!lo) fr([94, 30], [86, 55], 0.05, [0.12, -1, -0.15], [0.3, -0.5, -0.4], 0.013, 0.4, 'hairFringeR', 0.016)
  // ---- mid coverage: flowing from the crown whorl over the top (rigid)
  const cover = hi ? [70, 112, 145, 35, 0, 180, 215, 325] : lo ? [90, 0, 180, 270] : [80, 135, 20, 180, 330]
  cover.forEach((A, k) => {
    const o = outAt(A)
    L.push({
      r: [270 + (A - 90) * 0.3, 24], e: [A + 12, 56 + (k % 3) * 6], lift: 0.03 + (k % 2) * 0.006, len: 0.028, grow: 0.025,
      dir: [o[0] * 0.5, -1, o[2] * 0.5], bend: 0.3, w: 0.024, layer: 0.7, twist: (hash(k * 5.7) - 0.5) * 0.8, chain: null,
      wild: [o[0] * 0.03, 0.02, o[2] * 0.03],
    })
  })
  // ---- outer volume flicks: crown (up / back) + temples (sideways)
  const crown = hi ? [-1, 0, 1] : lo ? [0] : [-1, 1]
  for (const s of crown) {
    L.push({ r: [270 + s * 20, 8], e: [270 + s * 35, 38], lift: 0.04, len: 0.04, grow: 0.03, dir: [s * 0.4, 0.6, 1], bend: 0.3, flick: [s * 0.3, 1, 0.4], fk: 0.25, w: 0.017, layer: 1, chain: 'hairCrown', wild: [s * 0.015, 0.008, 0.02] })
  }
  L.push({ r: [60, 18], e: [14, 58], lift: 0.036, len: 0.05, grow: 0.03, dir: [1, 0.1, 0.05], bend: 0.3, flick: [0.6, 0.85, 0.1], fk: 0.25, w: 0.017, layer: 1, chain: 'hairTempleR', wild: [0.03, 0.03, 0] })
  if (!lo) L.push({ r: [40, 25], e: [352, 66], lift: 0.034, len: 0.045, grow: 0.03, dir: [0.9, -0.3, 0.3], bend: 0.3, flick: [0.7, 0.6, 0.3], fk: 0.25, w: 0.016, layer: 0.9, chain: 'hairTempleR', wild: [0.03, 0.02, 0.01] })
  L.push({ r: [150, 20], e: [172, 58], lift: 0.034, len: 0.045, grow: 0.03, dir: [-1, 0.05, 0.15], bend: 0.3, flick: [-0.6, 0.8, 0.2], fk: 0.25, w: 0.016, layer: 1, chain: 'hairTempleL', wild: [-0.03, 0.03, 0] })
  // ---- the golden strand: parting -> left temple -> S-curve down the LEFT cheek, curl at the jaw
  L.push({
    r: [118, 26], e: [130, 56], lift: 0.028, len: 0.11, grow: 0.05, dir: [0, -1, 0], w: 0.0028, th: 0.7, layer: 1, gold: true,
    chain: 'hairGold', margin: 0.005, wild: [-0.01, 0, -0.004],
    path: [[-0.071, 1.706, -0.074], [-0.079, 1.668, -0.058], [-0.074, 1.638, -0.049], [-0.08, 1.614, -0.039], [-0.09, 1.604, -0.03]],
  })
  return L
}

const catmull = (p0: Vector3, p1: Vector3, p2: Vector3, p3: Vector3, t: number): Vector3 => {
  const t2 = t * t
  const t3 = t2 * t
  return new Vector3(
    0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
    0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
    0.5 * (2 * p1.z + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3),
  )
}

export function buildMaleHair(ctx: PartContext, g: Geo, chains: string[]): void {
  const { rig, profile } = ctx
  const hi = ctx.quality === 'high' || ctx.quality === 'ultra'
  const lo = ctx.quality === 'low'
  const C = profile.head.center
  const R = profile.head.radii
  const head = rig.index('head')
  const sph = (thDeg: number, phDeg: number) => {
    const th = thDeg * D
    const ph = phDeg * D
    return new Vector3(Math.sin(ph) * Math.cos(th), Math.cos(ph), -Math.sin(ph) * Math.sin(th))
  }
  const onScalp = (d: Vector3, off: number) => new Vector3(C[0] + d.x * (R[0] + off), C[1] + d.y * (R[1] + off), C[2] + d.z * (R[2] + off))

  // ---- scalp cap (dark roots), notched above the ears so both ears stay visible
  {
    const cols = hi ? 40 : lo ? 20 : 28
    const rows = hi ? 12 : lo ? 6 : 9
    const earNotch = (th: number) => {
      let s = 0
      for (const e of [-0.12, PI + 0.12]) {
        let d = Math.abs(th - e) % TAU
        if (d > PI) d = TAU - d
        s += Math.exp(-((d / 0.34) ** 2))
      }
      return s
    }
    const phMax = (th: number) => 1.62 - 0.66 * Math.sin(th) + 0.12 * Math.cos(2 * th) - 0.4 * earNotch(th)
    const rng = g.grid(rows, cols, (i, j) => {
      const th = (j / cols) * TAU
      const ph = Math.max(0.02, (i / rows) * phMax(th))
      const p = onScalp(sph(th / D, ph / D), 0.006 - 0.002 * (i / rows))
      return { p: [p.x, p.y, p.z], m: [0.5, -1, 0.1 * (i / rows), 1], h: [0, 0, 0, 0] }
    }, { closed: true, out: (p) => [p[0] - C[0], p[1] - C[1], p[2] - C[2]] })
    g.skinRigid(head, rng)
  }

  // ---- collisions (bind pose): head ellipsoid, ears, neck / shoulders / back
  const tmp = { x: 0, y: 0, z: 0 }
  const ears = [1, -1].map((s) => new Vector3(s * 0.076, C[1] - 0.012, C[2] + 0.012))
  const collide = (p: Vector3, margin: number) => {
    const ax = R[0] + margin
    const ay = R[1] + margin
    const az = R[2] + margin
    const qx = (p.x - C[0]) / ax
    const qy = (p.y - C[1]) / ay
    const qz = (p.z - C[2]) / az
    const l = Math.hypot(qx, qy, qz)
    if (l < 1 && l > 1e-6) p.set(C[0] + (qx / l) * ax, C[1] + (qy / l) * ay, C[2] + (qz / l) * az)
    for (const e of ears) {
      const ex = 0.017 + margin * 0.5
      const ey = 0.037 + margin * 0.5
      const ez = 0.027 + margin * 0.5
      const ux = (p.x - e.x) / ex
      const uy = (p.y - e.y) / ey
      const uz = (p.z - e.z) / ez
      const m = Math.hypot(ux, uy, uz)
      if (m < 1 && m > 1e-6) p.set(e.x + (ux / m) * ex, e.y + (uy / m) * ey, e.z + (uz / m) * ez)
    }
    if (p.y < 1.6) {
      const r = torsoAt(profile, p.y)
      const a = Math.atan2(-(p.z - r.cz), p.x)
      const backness = Math.max(0, -Math.sin(a))
      const clear = lerp(0.03 + 0.06 * backness, 0.022, smooth(1.42, 1.5, p.y))
      torsoPoint(profile, p.y, a, clear, tmp)
      const need = Math.hypot(tmp.x, tmp.z - r.cz)
      const have = Math.hypot(p.x, p.z - r.cz)
      if (have < need) {
        p.x = tmp.x
        p.z = tmp.z
      }
    }
  }

  const pathOf = (Lk: Lock) => {
    const pts: Vector3[] = []
    const d0 = sph(Lk.r[0], Lk.r[1])
    const d1 = sph(Lk.e[0], Lk.e[1])
    const NS = 8
    for (let k = 0; k <= NS; k++) {
      const t = k / NS
      const d = d0.clone().lerp(d1, t).normalize()
      pts.push(onScalp(d, 0.004 + (Lk.lift - 0.004) * smooth(0, 0.5, t)))
    }
    const step = 0.01
    const margin = Lk.margin ?? 0.008
    const p = pts[NS].clone()
    const dir = p.clone().sub(pts[NS - 1]).normalize()
    let celN = pts.length
    if (Lk.path) {
      const cps = [pts[NS - 1].clone(), pts[NS].clone(), ...Lk.path.map((q) => new Vector3(q[0], q[1], q[2]))]
      const last = cps[cps.length - 1]
      cps.push(last.clone().add(last.clone().sub(cps[cps.length - 2])))
      for (let s = 1; s < cps.length - 2; s++) {
        const n = Math.max(1, Math.round(cps[s].distanceTo(cps[s + 1]) / step))
        for (let k = 1; k <= n; k++) {
          const q = catmull(cps[s - 1], cps[s], cps[s + 1], cps[s + 2], k / n)
          collide(q, margin)
          pts.push(q)
        }
      }
      celN = pts.length
      p.copy(pts[pts.length - 1])
      dir.copy(p).sub(pts[pts.length - 2]).normalize()
      const down = new Vector3(0, -1, 0)
      for (let k = 0; k < Math.ceil(Lk.grow / step); k++) {
        dir.lerp(down, 0.15).normalize()
        p.addScaledVector(dir, step)
        collide(p, margin)
        pts.push(p.clone())
      }
      return { pts, scalpN: NS + 1, celN }
    }
    const target = new Vector3(Lk.dir[0], Lk.dir[1], Lk.dir[2]).normalize()
    const flick = Lk.flick ? new Vector3(Lk.flick[0], Lk.flick[1], Lk.flick[2]).normalize() : null
    const fallT = new Vector3(Lk.dir[0] * 0.5, -1, Lk.dir[2] * 0.5).normalize()
    const nC = Math.max(2, Math.ceil(Lk.len / step))
    const nG = Math.ceil(Lk.grow / step)
    const bend = Lk.bend ?? 0.2
    for (let k = 1; k <= nC + nG; k++) {
      const s = k / nC
      let tg = target
      let rate = bend
      if (k > nC) {
        tg = fallT
        rate = 0.12
      } else if (flick && s > 0.55) {
        tg = flick
        rate = Lk.fk ?? 0.2
      }
      dir.lerp(tg, rate).normalize()
      p.addScaledVector(dir, step)
      collide(p, margin)
      pts.push(p.clone())
      if (k === nC) celN = pts.length
    }
    return { pts, scalpN: NS + 1, celN }
  }

  // ---- expand duplicates (under-layer copies) and build
  const list: Lock[] = []
  for (const Lk of lockList(hi, lo)) {
    list.push(Lk)
    if (Lk.dup) {
      list.push({ ...Lk, r: [Lk.r[0] + 7, Lk.r[1] + 3], e: [Lk.e[0] + 7, Lk.e[1] + 2], lift: Lk.lift - 0.007, len: Lk.len * 0.85, w: Lk.w * 0.9, layer: Lk.layer * 0.55, twist: -(Lk.twist ?? 0), dup: false })
    }
  }
  const chainBones = new Map<string, number[]>()
  let backGi = 0
  const sides = 6
  const ringStep = hi ? 0.0135 : lo ? 0.02 : 0.016
  const T = new Vector3()
  const N = new Vector3()
  const B = new Vector3()
  const c = new Vector3()
  const tmpV = new Vector3()
  list.forEach((Lk, li) => {
    const { pts, scalpN, celN } = pathOf(Lk)
    const arc: number[] = [0]
    for (let k = 1; k < pts.length; k++) arc.push(arc[k - 1] + pts[k].distanceTo(pts[k - 1]))
    const total = arc[arc.length - 1]
    const scalpArc = arc[scalpN - 1]
    const freeArc = Math.max(1e-4, total - scalpArc)
    const vis = Math.min(1, arc[celN - 1] / total)
    // chain (first lock of a key = representative)
    let bones: number[] | null = null
    if (Lk.chain) {
      bones = chainBones.get(Lk.chain) ?? null
      if (!bones) {
        const NB = freeArc >= 0.15 ? 4 : freeArc >= 0.075 ? 3 : 2
        const cpts: Vector3[] = []
        for (let k = 0; k <= NB; k++) {
          const d = scalpArc + (k / NB) * freeArc
          let s = 1
          while (s < arc.length - 1 && arc[s] < d) s++
          const f = (d - arc[s - 1]) / Math.max(1e-6, arc[s] - arc[s - 1])
          cpts.push(pts[s - 1].clone().lerp(pts[s], Math.min(1, Math.max(0, f))))
        }
        const cfg = chainCfg(Lk.chain)
        const spec = rig.addChain(Lk.chain, 'head', cpts, {
          kind: 'hair', stiffness: cfg.stiffness, damping: 0.12, gravity: cfg.gravity, wind: cfg.wind, drag: 0.5, radius: cfg.radius, collide: true,
          group: cfg.group, groupIndex: cfg.group ? backGi++ : undefined, supernatural: 1,
        })
        chains.push(`${Lk.chain} (hair, head, ${NB} bones, stiff ${cfg.stiffness}, wind ${cfg.wind}${cfg.group ? `, group ${cfg.group}` : ''})`)
        bones = spec.bones.map((b) => rig.index(b))
        chainBones.set(Lk.chain, bones)
      }
    }
    const id = hash(li * 9.7 + 0.37)
    const rings = Math.max(8, Math.min(26, Math.round(total / ringStep)))
    const start = g.count
    const sample = (d: number, o: Vector3, t: Vector3) => {
      let s = 1
      while (s < arc.length - 1 && arc[s] < d) s++
      const f = (d - arc[s - 1]) / Math.max(1e-6, arc[s] - arc[s - 1])
      o.copy(pts[s - 1]).lerp(pts[s], Math.min(1, Math.max(0, f)))
      t.subVectors(pts[s], pts[s - 1]).normalize()
    }
    // parallel-transport frame
    sample(0, c, T)
    N.set(c.x - C[0], c.y - C[1], c.z - C[2]).addScaledVector(T, -tmpV.set(c.x - C[0], c.y - C[1], c.z - C[2]).dot(T)).normalize()
    const thR = Lk.th ?? 0.36
    const wild = Lk.wild ?? [0, 0, 0]
    const gold = Lk.gold ? 2 : 0
    for (let i = 0; i <= rings; i++) {
      const u = i / rings
      const d = u * total
      sample(d, c, T)
      N.addScaledVector(T, -N.dot(T))
      if (N.lengthSq() < 1e-8) N.set(c.x - C[0], c.y - C[1], c.z - C[2]).addScaledVector(T, -tmpV.set(c.x - C[0], c.y - C[1], c.z - C[2]).dot(T))
      N.normalize()
      B.crossVectors(T, N).normalize()
      const tw = (Lk.twist ?? 0) * smooth(0.25, 1, u)
      const cb = Math.cos(tw)
      const sb = Math.sin(tw)
      const Bt = new Vector3().copy(B).multiplyScalar(cb).addScaledVector(N, sb)
      const Nt = new Vector3().copy(N).multiplyScalar(cb).addScaledVector(B, -sb)
      const w = Lk.w * (0.72 + 0.28 * smooth(0, 0.3, u)) * (1 - 0.9 * smooth(0.72, 1, u))
      const thk = Math.max(0.0012, w * thR)
      const centre = c.clone().addScaledVector(Bt, Math.sin(u * 9 + id * 6) * 0.0018 * smooth(0.2, 0.5, u))
      const wk = smooth(0.25, 1, u)
      for (let j = 0; j < sides; j++) {
        const a = (j / sides) * TAU + 0.0001
        const ca = Math.cos(a)
        const sa = Math.sin(a)
        const v = centre.clone().addScaledVector(Bt, ca * w).addScaledVector(Nt, sa * thk - 0.3 * ca * ca * w)
        g.vert({ p: [v.x, v.y, v.z], m: [0.5 + 0.5 * ca, id, u, vis], c: [centre.x, centre.y, centre.z], h: [wild[0] * wk, wild[1] * wk, wild[2] * wk, Lk.layer + gold] })
      }
      // weights
      let wl: Array<[number, number]>
      if (!bones || d <= scalpArc) wl = [[head, 1]]
      else {
        const fs = (d - scalpArc) / freeArc
        const k = smooth(0, 0.15, fs)
        wl = [[head, 1 - k]]
        chainWeights(bones, fs, k, wl)
      }
      for (let j = 0; j < sides; j++) g.setWeights(start + i * sides + j, wl)
    }
    for (let i = 0; i < rings; i++) {
      for (let j = 0; j < sides; j++) {
        const a = start + i * sides + j
        const b = start + (i + 1) * sides + j
        const cc = start + i * sides + ((j + 1) % sides)
        const dd = start + (i + 1) * sides + ((j + 1) % sides)
        g.tri(a, b, cc)
        g.tri(b, dd, cc)
      }
    }
  })
}

import { BufferAttribute, Vector3, type Bone, type BufferGeometry } from 'three'
import { computeSpread, rigidSkin, type CharacterRig, type ChainSpec } from '../../rig'
import { torsoAt } from '../../bodyProfile'
import type { PartContext } from '../../types'
import { grid, polyLength, resample, seeded, smooth } from './geo'

/** chain names created here (for the report) */
export const FEMALE_HAIR_CHAINS: string[] = []

/** scalp point: beta 0 = front (-Z), PI/2 = right (+X); phi = elevation; off = height above the head ellipsoid */
function scalpPoint(ctx: PartContext, beta: number, phi: number, off: number, o: Vector3): Vector3 {
  const h = ctx.profile.head
  return o.set(
    h.center[0] + Math.sin(beta) * Math.cos(phi) * (h.radii[0] + off),
    h.center[1] + Math.sin(phi) * (h.radii[1] + off * 0.9) + 0.004,
    h.center[2] - Math.cos(beta) * Math.cos(phi) * (h.radii[2] + off),
  )
}

// braid (her LEFT = -X): from the side part over the temple, above + behind the ear to the nape
// (beta, phi, height above the head ellipsoid)
const BRAID_CTRL: Array<[number, number, number]> = [
  [-0.4, 1.14, 0.019],
  [-0.82, 0.95, 0.021],
  [-1.22, 0.7, 0.022],
  [-1.6, 0.44, 0.023],
  [-1.98, 0.22, 0.026],
  [-2.3, -0.02, 0.033],
  [-2.6, -0.24, 0.041],
  [-2.84, -0.42, 0.046],
]

export interface BraidFrame {
  pts: Vector3[]
  /** outward (away from the head) unit normals */
  nor: Vector3[]
  /** arc length at each point */
  acc: number[]
}

/** centre line of the braid (shared with the accessories: flower ornament, fallen crown spikes) */
export function femaleBraidFrame(ctx: PartContext, count = 64): BraidFrame {
  const h = ctx.profile.head
  const C = new Vector3(...h.center)
  const ctrl = BRAID_CTRL.map(([b, p, o]) => scalpPoint(ctx, b, p, o, new Vector3()))
  const pts = resample(ctrl, count)
  const nor = pts.map((p) => new Vector3().subVectors(p, C).normalize())
  const acc = [0]
  for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + pts[i].distanceTo(pts[i - 1]))
  return { pts, nor, acc }
}

/**
 * Hair (AELIRA): a scalp cap with a side part on her left (rigid), curved fringe locks from
 * the part (rigid, above the eyes), wavy face-framing locks and a curtain of long wavy back
 * locks on chains (group 'fHair', ordered right -> left; the left ear stays free), and a
 * three-strand braid from the part down her left side behind the ear (interleaved lobes,
 * rigid to the head). Strands are built at the fallen length; the celestial (waist) length
 * is shown by collapsing the ribbon width past the visible length (uChGrow lengthens it,
 * tips taper; identical in the shadow pass).
 */
export function buildHair(ctx: PartContext, q: number): BufferGeometry[] {
  const rig = ctx.rig
  const head = ctx.profile.head
  const C = new Vector3(...head.center)
  const rnd = seeded(4242)
  const out: BufferGeometry[] = []

  const scalp = (beta: number, phi: number, off: number, o: Vector3) => scalpPoint(ctx, beta, phi, off, o)
  const hairline = (beta: number) => {
    const c = Math.cos(beta)
    const wf = Math.max(c, 0)
    const wb = Math.max(-c, 0)
    return 0.02 + 0.5 * Math.pow(wf, 1.6) - 0.78 * Math.pow(wb, 1.1)
  }
  const PART = -0.36

  // ---- cap (aFab.z carries the signed angular distance to the part line for the shader)
  const cap = grid({
    rows: Math.round(20 * q),
    cols: Math.round(48 * q),
    closed: true,
    point(u, v, o) {
      const beta = u * Math.PI * 2
      const phi = Math.PI / 2 - v * (Math.PI / 2 - hairline(beta))
      const off = 0.011 + 0.007 * Math.sin(Math.max(phi, 0)) + 0.004 * Math.max(-Math.cos(beta), 0)
      scalp(beta, phi, off, o)
    },
    fab: (u, v) => [v * 0.18, 1, Math.sin(u * Math.PI * 2), 0.5],
    outward: (p, o) => o.subVectors(p, C),
  })
  rigidSkin(cap, rig, 'head')
  computeSpread(cap, rig)
  out.push(cap)

  const lockRibbons = (
    path: Vector3[],
    outwardAt: (p: Vector3, s: number, o: Vector3) => Vector3,
    width: (s: number, L: number) => number,
    lenC: number,
    chain: ChainSpec | null,
    sStart: number,
    layers: number,
    lenF = 0,
  ): void => {
    const rows = Math.max(10, Math.round(24 * q))
    const pts = resample(path, rows)
    const L = polyLength(pts)
    const acc = [0]
    for (let i = 1; i < pts.length; i++) acc.push(acc[i - 1] + pts[i].distanceTo(pts[i - 1]))
    const T = new Vector3()
    const N = new Vector3()
    const W = new Vector3()
    const centre = new Vector3()
    for (let layer = 0; layer < layers; layer++) {
      const lr = rnd()
      const depth = layer * 0.007
      const shift = (layer === 0 ? 0 : layer === 1 ? 0.35 : -0.4) + (rnd() - 0.5) * 0.1
      const wk = layer === 0 ? 1 : 0.8 - layer * 0.08
      const lk = 1 - layer * 0.04 - rnd() * 0.03
      const geo = grid({
        rows,
        cols: 4,
        point(u, v, o) {
          const i = Math.round(v * (rows - 1))
          const s = acc[i]
          const p = pts[i]
          const pn = pts[Math.min(i + 1, rows - 1)]
          const pp = pts[Math.max(i - 1, 0)]
          T.subVectors(pn, pp).normalize()
          outwardAt(p, s, N)
          W.crossVectors(T, N).normalize()
          N.crossVectors(W, T).normalize()
          const w = width(s, L) * wk
          const a = (u * 2 - 1 + shift) * w
          const bow = 0.006 * (1 - (u * 2 - 1) ** 2)
          centre.copy(p).addScaledVector(N, depth + 0.002)
          o.copy(centre).addScaledVector(W, a).addScaledVector(N, bow)
        },
        fab(u, v) {
          const i = Math.round(v * (rows - 1))
          return [acc[i], L, u * 2 - 1, lr]
        },
        fx(_u, v) {
          const i = Math.round(v * (rows - 1))
          return [acc[i], lenC * lk, lenF > 0 ? lenF : L * lk, 0.14]
        },
        off(_u, v, p, o) {
          // collapse only the width (keeps the depth layering)
          const i = Math.round(v * (rows - 1))
          const pp = pts[i]
          outwardAt(pp, acc[i], N)
          o.subVectors(p, pp).addScaledVector(N, -(depth + 0.002))
        },
        outward: (p, o) => {
          o.set(p.x - C.x, 0, p.z - C.z + 0.02)
        },
      })
      if (chain) skinAlong(geo, rig, chain, sStart, acc, rows)
      else rigidSkin(geo, rig, 'head')
      computeSpread(geo, rig)
      out.push(geo)
    }
  }

  const backZ = (y: number) => {
    const r = torsoAt(ctx.profile, Math.max(y, 0.86))
    return r.cz + r.hz + r.back
  }
  // the cape lies on the back (same formula as garments.buildCape); the hair falls over it
  const capeTop = backZ(1.34) + 0.026
  const hairZ = (y: number) => Math.max(backZ(y) + 0.03, capeTop + (1.34 - y) * 0.2 + 0.035)

  // ---- long wavy back locks (curtain): from her right side over the back to behind her left ear
  const n = q < 0.7 ? 10 : q > 1.1 ? 18 : 16
  const layers = q < 0.7 ? 2 : 3
  const bones = q < 0.7 ? 5 : 7
  const b0 = 1.3
  const b1 = Math.PI * 2 - 2.0
  for (let k = 0; k < n; k++) {
    const f = (k + 0.5) / n
    const beta = b0 + f * (b1 - b0)
    const side = Math.sin(beta)
    const backness = Math.max(-Math.cos(beta), 0)
    const path: Vector3[] = []
    const rootPhi = 0.95 + 0.25 * backness
    for (let i = 0; i < 4; i++) {
      const phi = rootPhi + (Math.max(hairline(beta) - 0.1, -0.32) - rootPhi) * (i / 3)
      path.push(scalp(beta, phi, 0.017, new Vector3()))
    }
    const x0 = side * (0.06 + 0.07 * (1 - backness))
    const yEnd = 0.62 + rnd() * 0.08 + 0.12 * (1 - backness)
    const ph = k * 1.9 + rnd() * 2
    const amp = 0.011 + 0.006 * rnd()
    for (let y = 1.36; y > yEnd + 0.01; y -= 0.075) {
      const spread = 1 + (1.36 - y) * 0.45
      const wv = Math.sin((1.36 - y) * 17 + ph) * amp * smooth((1.36 - y) / 0.12)
      path.push(new Vector3(x0 * spread + wv + (rnd() - 0.5) * 0.006, y, hairZ(y) + (1 - backness) * 0.012 + Math.cos((1.36 - y) * 17 + ph) * 0.004))
    }
    path.push(new Vector3(x0 * (1 + (1.36 - yEnd) * 0.45) + Math.sin((1.36 - yEnd) * 17 + ph) * amp, yEnd, hairZ(yEnd) + (1 - backness) * 0.012))
    // chain from the nape down
    const sub = path.slice(3)
    const chainPts = resample(sub, bones + 1)
    const chain = rig.addChain(`fHair${k}`, 'head', chainPts, {
      kind: 'hair',
      stiffness: 0.07,
      damping: 0.12,
      gravity: 1,
      wind: 0.85,
      drag: 0.55,
      radius: 0.028,
      collide: true,
      group: 'fHair',
      groupIndex: k,
      supernatural: 1,
    })
    FEMALE_HAIR_CHAINS.push(`fHair${k}`)
    const sNape = polyLength(path.slice(0, 4))
    // celestial: waist length at the back, layered (sides shorter)
    const below = resample(sub, 40)
    let lenC = sNape
    const yC = 1.0 + 0.1 * (1 - backness) + rnd() * 0.03
    for (let i = 1; i < below.length && below[i].y > yC; i++) lenC += below[i].distanceTo(below[i - 1])
    lockRibbons(
      path,
      (p, s, o) => (s < sNape ? o.subVectors(p, C).normalize() : o.set(p.x * 0.6, 0, p.z - 0.02).normalize()),
      (s, L) => (0.026 + 0.012 * smooth(s / 0.25)) * (1 - 0.8 * smooth((s - L * 0.55) / (L * 0.45))) * (1 + 0.18 * (1 - backness)),
      lenC,
      chain,
      sNape,
      layers,
    )
  }

  // ---- wavy face-framing locks (chains, in front of the shoulders); her left ones stay in front of the ear
  for (const sd of [1, -1]) {
    for (let j = 0; j < 2; j++) {
      // her right: over the ear (hidden like in the portrait); her left: in front of the ear, the earring stays free
      const beta = sd * (sd > 0 ? 1.2 + j * 0.28 : 0.9 + j * 0.22)
      const path: Vector3[] = []
      for (let i = 0; i < 3; i++) path.push(scalp(beta, 0.95 - i * 0.42, 0.017 + 0.004 * j, new Vector3()))
      const zf = (j === 0 ? -0.105 : -0.07) - (sd < 0 ? 0.012 : 0)
      const xs = sd * (sd > 0 ? 1.08 : 1)
      const wv = (y: number) => Math.sin((1.45 - y) * 21 + j * 1.3) * 0.02 * smooth((1.45 - y) / 0.1)
      if (sd < 0) path.push(new Vector3(-0.098 - j * 0.02, 1.47, -0.084 + j * 0.03))
      else path.push(new Vector3(xs * (0.083 + j * 0.02), 1.44, -0.045 + j * 0.03))
      for (const y of [1.34, 1.24, 1.14, 1.04, 0.96]) {
        path.push(new Vector3(xs * (0.118 + j * 0.02) + sd * wv(y), y, zf + 0.015 * (1.34 - y) + Math.cos((1.45 - y) * 16 + j) * 0.006))
      }
      const chainPts = resample(path.slice(2), 5)
      const chain = rig.addChain(`fLock${sd > 0 ? 'R' : 'L'}${j}`, 'head', chainPts, {
        kind: 'hair',
        stiffness: 0.09,
        damping: 0.14,
        gravity: 1,
        wind: 0.7,
        drag: 0.5,
        radius: 0.022,
        collide: true,
        supernatural: 1,
      })
      FEMALE_HAIR_CHAINS.push(chain.name)
      const sStart = polyLength(path.slice(0, 3))
      const lenC = sStart + polyLength(resample(path.slice(2, 7), 12)) - 0.03 * j
      lockRibbons(
        path,
        (p, s, o) => (s < sStart ? o.subVectors(p, C).normalize() : o.set(p.x, 0, Math.min(p.z, -0.01)).normalize()),
        (s, L) => (0.017 + 0.007 * smooth(s / 0.2)) * (1 - 0.78 * smooth((s - L * 0.5) / (L * 0.5))) * (sd > 0 ? 1.15 : 0.85),
        lenC,
        chain,
        sStart,
        2,
      )
    }
  }

  // ---- curved fringe locks from the side part (rigid), tips above the eyes / at the temples
  // control points (beta, phi, off); the part is on her left (beta < 0), hair sweeps to her right
  const FRINGE: Array<{ c: Array<[number, number, number]>; w: number; layers: number }> = [
    // central lock: falls from the part to between the brows
    { c: [[PART + 0.06, 1.3, 0.016], [-0.2, 0.98, 0.026], [-0.05, 0.66, 0.026], [0.03, 0.42, 0.02], [0.0, 0.25, 0.016]], w: 0.021, layers: 2 },
    // over her right brow to the temple
    { c: [[PART + 0.14, 1.32, 0.016], [0.12, 1.04, 0.028], [0.42, 0.7, 0.028], [0.6, 0.42, 0.022], [0.7, 0.16, 0.018]], w: 0.024, layers: 2 },
    // long curved lock over her right temple / cheek
    { c: [[PART + 0.3, 1.25, 0.017], [0.45, 0.98, 0.03], [0.85, 0.58, 0.03], [0.98, 0.2, 0.024], [1.0, -0.15, 0.02], [0.94, -0.42, 0.018]], w: 0.025, layers: 2 },
    // from the part over her left forehead, curling toward the middle
    { c: [[PART - 0.02, 1.26, 0.016], [-0.46, 0.96, 0.024], [-0.4, 0.66, 0.024], [-0.24, 0.43, 0.019], [-0.1, 0.3, 0.016]], w: 0.018, layers: 1 },
    // crown volume swept to her right
    { c: [[PART + 0.1, 1.42, 0.016], [0.35, 1.18, 0.03], [0.82, 0.88, 0.032], [1.12, 0.56, 0.028], [1.26, 0.3, 0.022]], w: 0.03, layers: 2 },
    // a thin lock between the two brows
    { c: [[PART + 0.2, 1.28, 0.017], [0.1, 0.98, 0.027], [0.16, 0.66, 0.025], [0.12, 0.44, 0.02], [0.06, 0.29, 0.016]], w: 0.014, layers: 1 },
  ]
  const fr = q < 0.7 ? 4 : FRINGE.length
  for (let k = 0; k < fr; k++) {
    const spec = FRINGE[k]
    const path = spec.c.map(([b, p, o]) => scalp(b, p, o, new Vector3()))
    const L = polyLength(resample(path, 24))
    lockRibbons(
      path,
      (p, _s, o) => o.subVectors(p, C).normalize(),
      (s) => spec.w * (0.85 + 0.25 * smooth(s / (L * 0.3))) * (1 - 0.82 * smooth((s - L * 0.45) / (L * 0.55))) + 0.002,
      L + 0.6,
      null,
      0,
      q < 0.7 ? 1 : spec.layers,
      L + 0.6,
    )
  }

  // ---- three-strand braid (interleaved lobes), rigid to the head
  out.push(...buildBraid(ctx, q))
  return out
}

/** plait: strand k follows lateral sin(th) and depth sin(2 th) (th = 2 PI s / period + 2 PI k / 3) */
function buildBraid(ctx: PartContext, q: number): BufferGeometry[] {
  const rig = ctx.rig
  const { pts, nor, acc } = femaleBraidFrame(ctx, 96)
  const L = acc[acc.length - 1]
  const P = 0.04
  const rows = Math.max(32, Math.round(66 * q))
  const cols = q < 0.7 ? 5 : 6
  const out: BufferGeometry[] = []
  const T = new Vector3()
  const W = new Vector3()
  const N = new Vector3()
  const at = (s: number, o: Vector3, n: Vector3) => {
    const f = Math.min(Math.max(s / L, 0), 1) * (pts.length - 1)
    const i = Math.min(Math.floor(f), pts.length - 2)
    const t = f - i
    o.copy(pts[i]).lerp(pts[i + 1], t)
    n.copy(nor[i]).lerp(nor[i + 1], t).normalize()
  }
  const P0 = new Vector3()
  const P1 = new Vector3()
  const N0 = new Vector3()
  const strandCentre = (k: number, s: number, o: Vector3) => {
    at(s, P0, N0)
    at(s + 0.002, P1, N)
    T.subVectors(P1, P0).normalize()
    W.crossVectors(T, N0).normalize()
    const sc = (0.55 + 0.45 * smooth(s / (L * 0.14))) * (1 - 0.25 * smooth((s - L * 0.8) / (L * 0.2)))
    const th = (s / P) * Math.PI * 2 + (k * Math.PI * 2) / 3
    o.copy(P0)
      .addScaledVector(W, Math.sin(th) * 0.0078 * sc)
      .addScaledVector(N0, (Math.sin(2 * th) * 0.0036 + 0.002) * sc)
    return sc
  }
  const c0 = new Vector3()
  const c1 = new Vector3()
  const st = new Vector3()
  const sn = new Vector3()
  const sw = new Vector3()
  const nOut = new Vector3()
  for (let k = 0; k < 3; k++) {
    const rr = 0.31 + k * 0.17
    const geo = grid({
      rows,
      cols,
      closed: true,
      point(u, v, o) {
        const s = v * L
        const sc = strandCentre(k, s, c0)
        strandCentre(k, s + 0.0015, c1)
        st.subVectors(c1, c0).normalize()
        at(s, P0, nOut)
        sn.copy(nOut).addScaledVector(st, -nOut.dot(st)).normalize()
        sw.crossVectors(st, sn).normalize()
        const a = u * Math.PI * 2
        const th = (s / P) * Math.PI * 2 + (k * Math.PI * 2) / 3
        // lobes: slightly fuller between the crossings
        const lobe = 0.86 + 0.2 * Math.abs(Math.cos(th))
        const end = 1 - 0.6 * smooth((v - 0.96) / 0.04)
        o.copy(c0)
          .addScaledVector(sw, Math.cos(a) * 0.0072 * sc * lobe * end)
          .addScaledVector(sn, Math.sin(a) * 0.0048 * sc * lobe * end)
      },
      fab(u, v) {
        return [0.1 + v * 0.3, 1, Math.cos(u * Math.PI * 2), rr]
      },
      fx(u, v) {
        // static piece: aFx.x carries ambient occlusion (strand passing under, inner side)
        const s = v * L
        const th = (s / P) * Math.PI * 2 + (k * Math.PI * 2) / 3
        const under = 0.5 - 0.5 * Math.sin(2 * th)
        const inner = Math.max(-Math.sin(u * Math.PI * 2), 0)
        return [Math.min(0.7, under * 0.42 + inner * 0.3), 0, 0, 0]
      },
      // (no orientation hint: the grid winding of a tube already faces outward)
    })
    rigidSkin(geo, rig, 'head')
    computeSpread(geo, rig)
    out.push(geo)
  }
  return out
}

/** skin weights along a chain by arc length (joints blended 50/50; scalp part rigid to the head) */
function skinAlong(g: BufferGeometry, rig: CharacterRig, chain: ChainSpec, sStart: number, acc: number[], rows: number): void {
  const n = g.getAttribute('position').count
  const cols = n / rows
  const jointS: number[] = [sStart]
  for (let i = 1; i < chain.points.length; i++) jointS.push(jointS[i - 1] + chain.points[i].distanceTo(chain.points[i - 1]))
  const headIdx = rig.index('head')
  const boneIdx = chain.bones.map((b: Bone) => rig.index(b))
  const idx = new Uint16Array(n * 4)
  const wts = new Float32Array(n * 4)
  for (let r = 0; r < rows; r++) {
    const s = acc[r]
    let i0 = headIdx
    let i1 = headIdx
    let w1 = 0
    if (s > sStart) {
      let j = 0
      while (j < boneIdx.length - 1 && s > jointS[j + 1]) j++
      const seg = jointS[j + 1] - jointS[j] || 1
      const f = Math.min(Math.max((s - jointS[j]) / seg, 0), 1.5)
      const prev = j === 0 ? headIdx : boneIdx[j - 1]
      const next = j + 1 < boneIdx.length ? boneIdx[j + 1] : boneIdx[j]
      if (f < 0.5) ((i0 = boneIdx[j]), (i1 = prev), (w1 = 0.5 - f))
      else ((i0 = boneIdx[j]), (i1 = next), (w1 = Math.min(f - 0.5, 0.5)))
    }
    for (let c = 0; c < cols; c++) {
      const k = (r * cols + c) * 4
      idx[k] = i0
      idx[k + 1] = i1
      wts[k] = 1 - w1
      wts[k + 1] = w1
    }
  }
  g.setAttribute('skinIndex', new BufferAttribute(idx, 4))
  g.setAttribute('skinWeight', new BufferAttribute(wts, 4))
}

import { BufferAttribute, Vector3, type Bone, type BufferGeometry } from 'three'
import { computeSpread, rigidSkin, type CharacterRig, type ChainSpec } from '../../rig'
import { torsoAt } from '../../bodyProfile'
import type { PartContext } from '../../types'
import { grid, polyLength, resample, seeded, smooth } from './geo'

/** chain names created here (for the report) */
export const FEMALE_HAIR_CHAINS: string[] = []

/**
 * Hair: a scalp cap (rigid to the head), a side-swept fringe (rigid), face-framing side
 * locks and a curtain of long back locks on chains (group 'fHair', ordered left -> right).
 * Each lock = 3 layered ribbons. Strands are built at the fallen length; the celestial
 * (waist) length is shown by collapsing the ribbon width past the visible length
 * (uChGrow lengthens it, tips taper; identical in the shadow pass).
 */
export function buildHair(ctx: PartContext, q: number): BufferGeometry[] {
  const rig = ctx.rig
  const head = ctx.profile.head
  const C = new Vector3(...head.center)
  const Rr = new Vector3(...head.radii)
  const rnd = seeded(4242)
  const out: BufferGeometry[] = []

  // scalp point: beta 0 = front (-Z), PI/2 = right (+X); phi = elevation
  const scalp = (beta: number, phi: number, off: number, o: Vector3) =>
    o.set(
      C.x + Math.sin(beta) * Math.cos(phi) * (Rr.x + off),
      C.y + Math.sin(phi) * (Rr.y + off * 0.9) + 0.004,
      C.z - Math.cos(beta) * Math.cos(phi) * (Rr.z + off),
    )
  const hairline = (beta: number) => {
    const c = Math.cos(beta)
    const wf = Math.max(c, 0)
    const wb = Math.max(-c, 0)
    return 0.02 + 0.5 * Math.pow(wf, 1.6) - 0.78 * Math.pow(wb, 1.1)
  }

  // ---- cap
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

  // ---- long back locks (curtain)
  const n = q < 0.7 ? 10 : q > 1.1 ? 18 : 16
  const layers = q < 0.7 ? 2 : 3
  const bones = q < 0.7 ? 5 : 7
  for (let k = 0; k < n; k++) {
    const f = (k + 0.5) / n
    const beta = 1.35 + f * (Math.PI * 2 - 2.7)
    const side = Math.sin(beta)
    const backness = Math.max(-Math.cos(beta), 0)
    const path: Vector3[] = []
    const rootPhi = 0.95 + 0.25 * backness
    for (let i = 0; i < 4; i++) {
      const phi = rootPhi + (Math.max(hairline(beta) - 0.1, -0.32) - rootPhi) * (i / 3)
      path.push(scalp(beta, phi, 0.017, new Vector3()))
    }
    const nape = path[path.length - 1]
    const x0 = side * (0.06 + 0.07 * (1 - backness))
    const yEnd = 0.62 + rnd() * 0.08 + 0.12 * (1 - backness)
    const ys = [1.36, 1.22, 1.06, 0.9, yEnd]
    for (const y of ys) {
      const spread = 1 + (1.36 - y) * 0.45
      path.push(new Vector3(x0 * spread + (rnd() - 0.5) * 0.01, y, hairZ(y) + (1 - backness) * 0.012))
    }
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
    // celestial: waist length, layered (sides shorter)
    const lenC = sNape + polyLength(resample(path.slice(3, 6), 8)) + (1.06 - (0.98 + 0.1 * (1 - backness) + rnd() * 0.03)) * 1.02
    lockRibbons(
      path,
      (p, s, o) => (s < sNape ? o.subVectors(p, C).normalize() : o.set(p.x * 0.6, 0, p.z - 0.02).normalize()),
      (s, L) => (0.026 + 0.012 * smooth(s / 0.25)) * (1 - 0.75 * smooth((s - L * 0.6) / (L * 0.4))) * (1 + 0.15 * (1 - backness)),
      lenC,
      chain,
      sNape,
      layers,
    )
    void nape
  }

  // ---- face-framing side locks (chains, in front of the shoulders)
  for (const sd of [1, -1]) {
    for (let j = 0; j < 2; j++) {
      const beta = sd * (1.05 + j * 0.28)
      const path: Vector3[] = []
      for (let i = 0; i < 3; i++) path.push(scalp(beta, 0.95 - i * 0.42, 0.017, new Vector3()))
      const zf = j === 0 ? -0.11 : -0.07
      path.push(new Vector3(sd * (0.085 + j * 0.02), 1.42, -0.04 + j * 0.03))
      path.push(new Vector3(sd * (0.115 + j * 0.02), 1.3, zf + 0.02))
      path.push(new Vector3(sd * (0.125 + j * 0.02), 1.17, zf))
      path.push(new Vector3(sd * (0.122 + j * 0.02), 0.98, zf + 0.03))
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
      const lenC = sStart + polyLength(resample(path.slice(2, 6), 10)) - 0.02 * j
      lockRibbons(
        path,
        (p, s, o) => (s < sStart ? o.subVectors(p, C).normalize() : o.set(p.x, 0, Math.min(p.z, -0.01)).normalize()),
        (s, L) => (0.018 + 0.006 * smooth(s / 0.2)) * (1 - 0.7 * smooth((s - L * 0.55) / (L * 0.45))),
        lenC,
        chain,
        sStart,
        2,
      )
    }
  }

  // ---- side-swept fringe (rigid to the head)
  const fr = q < 0.7 ? 5 : 8
  for (let k = 0; k < fr; k++) {
    const f = (k + 0.5) / fr
    const beta0 = -0.75 + f * 1.5
    const sweep = beta0 + 0.55 * (beta0 >= -0.15 ? 1 : -0.6)
    const path: Vector3[] = []
    for (let i = 0; i < 5; i++) {
      const t = i / 4
      const phi = 1.25 - t * (1.25 - (0.32 - 0.12 * Math.abs(Math.sin(sweep))))
      const b = beta0 + (sweep - beta0) * smooth(t)
      path.push(scalp(b, phi, 0.016 + 0.012 * Math.sin(t * Math.PI) + 0.004 * t, new Vector3()))
    }
    const L = polyLength(path)
    lockRibbons(
      path,
      (p, _s, o) => o.subVectors(p, C).normalize(),
      (s) => 0.02 * (1 - 0.8 * smooth((s - L * 0.5) / (L * 0.5))) + 0.004,
      L + 0.6,
      null,
      0,
      1,
      L + 0.6,
    )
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

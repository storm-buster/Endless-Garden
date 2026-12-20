import { BufferAttribute, BufferGeometry, Vector3 } from 'three'

/**
 * Procedural geometry of the celestial sword and its scabbard (sword-local frame):
 * blade along +Y, grip centre at the origin (the palm), crossguard at +guardY, blade
 * flats facing +-Z, edges toward +-X. Every vertex carries
 *   aSwUV  = (part, t along the piece, u across: blade -1 edge .. 0 ridge .. 1 edge)
 *   aSwJag = displacement toward the corrupted (jagged) shape, scaled in by uChArmor
 * The fallen-form extra spikes are collapsed to their base point (zero area) and only
 * unfold through aSwJag.
 */
export const SW_PART = { blade: 0, gold: 1, grip: 2, gem: 3, scabbard: 4, spike: 5 } as const

export interface SwordLayout {
  /** hilt scale (the female hand is smaller) */
  hs: number
  guardY: number
  bladeY0: number
  bladeLen: number
  tipY: number
}

export function swordLayout(hs: number): SwordLayout {
  const guardY = 0.088 * hs
  const bladeLen = 0.94
  return { hs, guardY, bladeY0: guardY, bladeLen, tipY: guardY + bladeLen }
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const fract = (x: number) => x - Math.floor(x)

export function bladeHalfWidth(t: number): number {
  const tip = Math.min(1, Math.max(0, (1 - t) / 0.17))
  return 0.0265 * (1 - 0.28 * t) * (1 + 0.06 * Math.sin(t * Math.PI)) * Math.pow(tip, 0.72)
}

export function bladeHalfThick(t: number): number {
  const tip = Math.min(1, Math.max(0, (1 - t) / 0.17))
  return 0.0062 * (1 - 0.45 * t) * Math.pow(tip, 0.5) + 0.0004
}

class Builder {
  pos: number[] = []
  nrm: number[] = []
  uv: number[] = []
  jag: number[] = []
  idx: number[] = []
  get count(): number {
    return this.pos.length / 3
  }
  v(p: Vector3, n: Vector3, part: number, t: number, u: number, j?: Vector3): number {
    this.pos.push(p.x, p.y, p.z)
    this.nrm.push(n.x, n.y, n.z)
    this.uv.push(part, t, u)
    if (j) this.jag.push(j.x, j.y, j.z)
    else this.jag.push(0, 0, 0)
    return this.count - 1
  }
  tri(a: number, b: number, c: number): void {
    this.idx.push(a, b, c)
  }
  quad(a: number, b: number, c: number, d: number): void {
    this.idx.push(a, b, c, a, c, d)
  }
  build(): BufferGeometry {
    // orient every triangle like its vertex normals (checked on the unfolded corrupted shape)
    const P = this.pos
    const J = this.jag
    const N = this.nrm
    const I = this.idx
    const pa = new Vector3()
    const pb = new Vector3()
    const pc = new Vector3()
    const e1 = new Vector3()
    const e2 = new Vector3()
    const vn = new Vector3()
    for (let i = 0; i < I.length; i += 3) {
      const a = I[i]
      const b = I[i + 1]
      const c = I[i + 2]
      pa.set(P[a * 3] + J[a * 3], P[a * 3 + 1] + J[a * 3 + 1], P[a * 3 + 2] + J[a * 3 + 2])
      pb.set(P[b * 3] + J[b * 3], P[b * 3 + 1] + J[b * 3 + 1], P[b * 3 + 2] + J[b * 3 + 2])
      pc.set(P[c * 3] + J[c * 3], P[c * 3 + 1] + J[c * 3 + 1], P[c * 3 + 2] + J[c * 3 + 2])
      e1.subVectors(pb, pa)
      e2.subVectors(pc, pa)
      e1.cross(e2)
      vn.set(N[a * 3] + N[b * 3] + N[c * 3], N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1], N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2])
      if (e1.dot(vn) < 0) {
        I[i + 1] = c
        I[i + 2] = b
      }
    }
    // never ship a zero / NaN normal (normalize(0) = NaN spreads through the bloom chain)
    for (let i = 0; i < N.length; i += 3) {
      const l = Math.hypot(N[i], N[i + 1], N[i + 2])
      if (!(l > 1e-6)) {
        N[i] = 0
        N[i + 1] = 1
        N[i + 2] = 0
      } else {
        N[i] /= l
        N[i + 1] /= l
        N[i + 2] /= l
      }
    }
    const g = new BufferGeometry()
    g.setAttribute('position', new BufferAttribute(new Float32Array(P), 3))
    g.setAttribute('normal', new BufferAttribute(new Float32Array(N), 3))
    g.setAttribute('aSwUV', new BufferAttribute(new Float32Array(this.uv), 3))
    g.setAttribute('aSwJag', new BufferAttribute(new Float32Array(J), 3))
    g.setIndex(I)
    g.computeBoundingSphere()
    return g
  }
}

// blade cross-section (x = u * halfWidth, z = v * halfThickness): edge bevel + diamond ridge
const RING: Array<[number, number]> = [
  [1, 0], [0.7, 0.38], [0, 1], [-0.7, 0.38], [-1, 0], [-0.7, -0.38], [0, -1], [0.7, -0.38],
]

function addBlade(B: Builder, L: SwordLayout, rows: number): void {
  const K = RING.length
  const pts: Vector3[][] = []
  const jags: Vector3[][] = []
  for (let i = 0; i <= rows; i++) {
    // denser rows toward the tip
    const t = 1 - Math.pow(1 - i / rows, 1.15)
    const w = bladeHalfWidth(t)
    const h = bladeHalfThick(t)
    const y = L.bladeY0 + t * L.bladeLen
    const row: Vector3[] = []
    const jr: Vector3[] = []
    for (let k = 0; k < K; k++) {
      const [rx, rz] = RING[k]
      row.push(new Vector3(rx * w, y, rz * h))
      // fallen: broader, serrated edges with barbs pointing at the hilt
      const j = new Vector3(rx * w * 0.16, 0, rz * h * 0.3)
      if (Math.abs(rx) === 1) {
        const s = fract(t * 12 + 0.35)
        const tooth = s < 0.72 ? s / 0.72 : (1 - s) / 0.28
        const keep = 1 - smooth(0.86, 1.0, t)
        const amp = 0.012 * (0.45 + 0.55 * (1 - t)) * keep * smooth(0.0, 0.05, t)
        j.x += rx * tooth * amp
        j.y += -0.007 * tooth * keep
      }
      jr.push(j)
    }
    pts.push(row)
    jags.push(jr)
  }
  const along = new Vector3()
  const tmp = new Vector3()
  const across = new Vector3()
  const n = new Vector3()
  const mid = new Vector3()
  for (let k = 0; k < K; k++) {
    const k2 = (k + 1) % K
    let pa = -1
    let pb = -1
    for (let i = 0; i <= rows; i++) {
      const a = pts[i][k]
      const b = pts[i][k2]
      const i0 = Math.max(0, i - 1)
      const i1 = Math.min(rows, i + 1)
      along.subVectors(pts[i1][k], pts[i0][k]).add(tmp.subVectors(pts[i1][k2], pts[i0][k2]))
      across.subVectors(pts[Math.min(i, rows - 1)][k2], pts[Math.min(i, rows - 1)][k])
      n.crossVectors(along, across).normalize()
      mid.set(RING[k][0] + RING[k2][0], 0, RING[k][1] + RING[k2][1])
      if (n.dot(mid) < 0) n.negate()
      const t = (a.y - L.bladeY0) / L.bladeLen
      const va = B.v(a, n, SW_PART.blade, t, RING[k][0], jags[i][k])
      const vb = B.v(b, n, SW_PART.blade, t, RING[k2][0], jags[i][k2])
      if (pa >= 0) B.quad(pa, pb, vb, va)
      pa = va
      pb = vb
    }
  }
}

/** Surface of revolution around Y; profile [radius, y] from bottom to top. */
function addLathe(B: Builder, profile: Array<[number, number]>, seg: number, part: number): void {
  const rows = profile.length
  const base = B.count
  const p = new Vector3()
  const n = new Vector3()
  for (let j = 0; j < rows; j++) {
    const [r, y] = profile[j]
    const jp = profile[Math.max(0, j - 1)]
    const jn = profile[Math.min(rows - 1, j + 1)]
    let nr = jn[1] - jp[1]
    let ny = -(jn[0] - jp[0])
    const l = Math.hypot(nr, ny) || 1
    nr /= l
    ny /= l
    for (let s = 0; s <= seg; s++) {
      const th = (s / seg) * Math.PI * 2
      const c = Math.cos(th)
      const sn = Math.sin(th)
      B.v(p.set(r * c, y, r * sn), n.set(nr * c, ny, nr * sn), part, y, s / seg)
    }
  }
  for (let j = 0; j < rows - 1; j++) {
    for (let s = 0; s < seg; s++) {
      const a = base + j * (seg + 1) + s
      B.quad(a, a + 1, a + seg + 2, a + seg + 1)
    }
  }
}

function addGuard(B: Builder, L: SwordLayout, gs: number, segs: number): void {
  const RS = 10
  const C = new Vector3()
  const K = new Vector3()
  const T = new Vector3()
  const Bn = new Vector3()
  const Z = new Vector3(0, 0, 1)
  const p = new Vector3()
  const n = new Vector3()
  const j = new Vector3()
  const cel = (s: number, out: Vector3) => {
    const as = Math.abs(s)
    return out.set(0.118 * gs * s, L.guardY + 0.05 * gs * Math.pow(as, 3), 0)
  }
  const fal = (s: number, out: Vector3) => {
    const as = Math.abs(s)
    return out.set(0.138 * gs * s * (1 + 0.1 * Math.pow(as, 3)), L.guardY + 0.008 - 0.048 * gs * Math.pow(as, 2.2), 0)
  }
  const base = B.count
  const q = new Vector3()
  for (let i = 0; i <= segs; i++) {
    const s = -1 + (2 * i) / segs
    const as = Math.abs(s)
    cel(s, C)
    fal(s, K)
    cel(Math.min(1, s + 0.01), T).sub(cel(Math.max(-1, s - 0.01), q)).normalize()
    Bn.crossVectors(T, Z).normalize()
    const close = Math.sqrt(Math.max(0, 1 - Math.pow(as, 10)))
    const r = (0.0085 * (1 - 0.5 * as) + 0.0055 * Math.exp(-(((as - 0.9) / 0.05) ** 2))) * close * gs
    const rc = 0.0098 * (1 - 0.94 * Math.pow(as, 1.6)) * gs
    // corrupted tube frame
    fal(Math.min(1, s + 0.01), q).sub(fal(Math.max(-1, s - 0.01), j)).normalize()
    const KB = new Vector3().crossVectors(q, Z).normalize()
    for (let k = 0; k <= RS; k++) {
      const th = (k / RS) * Math.PI * 2
      const c = Math.cos(th)
      const sn = Math.sin(th)
      p.copy(C).addScaledVector(Bn, c * r * 0.85).addScaledVector(Z, sn * r * 1.25)
      n.copy(Bn).multiplyScalar(c / 0.85).addScaledVector(Z, sn / 1.25).normalize()
      const dia = 1 / (Math.abs(c) + Math.abs(sn))
      j.copy(K).addScaledVector(KB, c * rc * 0.85 * dia).addScaledVector(Z, sn * rc * 1.2 * dia).sub(p)
      B.v(p, n, SW_PART.gold, as, k / RS, j)
    }
  }
  for (let i = 0; i < segs; i++) {
    for (let k = 0; k < RS; k++) {
      const a = base + i * (RS + 1) + k
      B.quad(a, a + 1, a + RS + 2, a + RS + 1)
    }
  }
}

/** Flat-shaded prism: an outline (XY) through several (scale, z) levels, capped at both ends. */
function addPrism(B: Builder, outline: Array<[number, number]>, levels: Array<[number, number]>, center: Vector3, part: number): void {
  const n = new Vector3()
  const e1 = new Vector3()
  const e2 = new Vector3()
  const c = new Vector3()
  const P = (li: number, k: number, out: Vector3) => {
    const [s, z] = levels[li]
    const o = outline[k % outline.length]
    return out.set(center.x + o[0] * s, center.y + o[1] * s, center.z + z)
  }
  const q = [new Vector3(), new Vector3(), new Vector3(), new Vector3()]
  for (let li = 0; li < levels.length - 1; li++) {
    for (let k = 0; k < outline.length; k++) {
      P(li, k, q[0])
      P(li, k + 1, q[1])
      P(li + 1, k + 1, q[2])
      P(li + 1, k, q[3])
      e1.subVectors(q[2], q[0])
      e2.subVectors(q[3], q[1])
      n.crossVectors(e1, e2).normalize()
      c.copy(q[0]).add(q[1]).add(q[2]).add(q[3]).multiplyScalar(0.25).sub(center)
      if (n.dot(c) < 0) n.negate()
      const a = B.v(q[0], n, part, 0.5, 0)
      const b = B.v(q[1], n, part, 0.5, 0)
      const d = B.v(q[2], n, part, 0.5, 0)
      const e = B.v(q[3], n, part, 0.5, 0)
      B.quad(a, b, d, e)
    }
  }
  for (const li of [0, levels.length - 1]) {
    const z = levels[li][1]
    n.set(0, 0, Math.sign(z) || 1)
    const cv = B.v(c.set(center.x, center.y, center.z + z), n, part, 0.5, 0)
    for (let k = 0; k < outline.length; k++) {
      const a = B.v(P(li, k, q[0]), n, part, 0.5, 0)
      const b = B.v(P(li, k + 1, q[1]), n, part, 0.5, 0)
      B.tri(cv, a, b)
    }
  }
}

function addEllipsoid(B: Builder, c: Vector3, r: Vector3, rings: number, seg: number, part: number): void {
  const base = B.count
  const p = new Vector3()
  const n = new Vector3()
  for (let i = 0; i <= rings; i++) {
    const phi = (i / rings) * Math.PI
    for (let s = 0; s <= seg; s++) {
      const th = (s / seg) * Math.PI * 2
      const x = Math.sin(phi) * Math.cos(th)
      const z = Math.sin(phi) * Math.sin(th)
      const y = Math.cos(phi)
      p.set(c.x + x * r.x, c.y + y * r.y, c.z + z * r.z)
      n.set(x / r.x, y / r.y, z / r.z).normalize()
      B.v(p, n, part, i / rings, s / seg)
    }
  }
  for (let i = 0; i < rings; i++) {
    for (let s = 0; s < seg; s++) {
      const a = base + i * (seg + 1) + s
      B.quad(a, a + 1, a + seg + 2, a + seg + 1)
    }
  }
}

/** Fallen-form spike: collapsed to `base` in the celestial form, unfolds via aSwJag. */
function addSpike(B: Builder, base: Vector3, dir: Vector3, len: number, r: number, seg = 6): void {
  const d = dir.clone().normalize()
  const u = new Vector3(0, 0, 1).cross(d)
  if (u.lengthSq() < 1e-4) u.set(1, 0, 0).cross(d)
  u.normalize()
  const v = new Vector3().crossVectors(d, u)
  const tip = base.clone().addScaledVector(d, len)
  const q0 = new Vector3()
  const q1 = new Vector3()
  const n = new Vector3()
  const e1 = new Vector3()
  const e2 = new Vector3()
  const j = new Vector3()
  const mid = new Vector3()
  for (let s = 0; s < seg; s++) {
    const a0 = (s / seg) * Math.PI * 2
    const a1 = ((s + 1) / seg) * Math.PI * 2
    q0.copy(base).addScaledVector(u, Math.cos(a0) * r).addScaledVector(v, Math.sin(a0) * r)
    q1.copy(base).addScaledVector(u, Math.cos(a1) * r).addScaledVector(v, Math.sin(a1) * r)
    e1.subVectors(q1, q0)
    e2.subVectors(tip, q0)
    n.crossVectors(e1, e2).normalize()
    mid.copy(q0).add(q1).multiplyScalar(0.5).sub(base)
    if (n.dot(mid) < 0) n.negate()
    const a = B.v(base, n, SW_PART.spike, 0, 0, j.subVectors(q0, base))
    const b = B.v(base, n, SW_PART.spike, 0, 0, j.subVectors(q1, base))
    const c = B.v(base, n, SW_PART.spike, 1, 0, j.subVectors(tip, base))
    B.tri(a, b, c)
  }
}

export function buildSwordGeometry(L: SwordLayout, quality: string): BufferGeometry {
  const B = new Builder()
  const low = quality === 'low'
  const hs = L.hs
  addBlade(B, L, low ? 44 : 72)
  const gy = L.guardY
  // grip: silk-wrapped, slightly swollen in the middle
  const grip: Array<[number, number]> = []
  const g0 = -0.084 * hs
  const g1 = 0.066 * hs
  for (let i = 0; i <= 12; i++) {
    const y = g0 + ((g1 - g0) * i) / 12
    const k = i / 12
    grip.push([(0.0142 + 0.0016 * Math.sin(k * Math.PI)) * hs, y])
  }
  addLathe(B, grip, 14, SW_PART.grip)
  // ferrules + pommel (gold)
  addLathe(B, [[0.0, g1 - 0.002 * hs], [0.0165 * hs, g1 - 0.001 * hs], [0.0178 * hs, g1 + 0.005 * hs], [0.0165 * hs, g1 + 0.011 * hs], [0.012 * hs, gy - 0.014 * hs]], 14, SW_PART.gold)
  addLathe(
    B,
    [
      [0.0, -0.152 * hs], [0.0035 * hs, -0.1505 * hs], [0.0055 * hs, -0.145 * hs], [0.0105 * hs, -0.139 * hs], [0.0165 * hs, -0.131 * hs],
      [0.0192 * hs, -0.121 * hs], [0.0175 * hs, -0.11 * hs], [0.0118 * hs, -0.1015 * hs], [0.0162 * hs, -0.0975 * hs],
      [0.0176 * hs, -0.091 * hs], [0.0163 * hs, g0 - 0.001 * hs], [0.0, g0 + 0.002 * hs],
    ],
    14,
    SW_PART.gold,
  )
  // pommel crystal (small luminous gem ring)
  addEllipsoid(B, new Vector3(0, -0.121 * hs, 0), new Vector3(0.0204, 0.0058, 0.0204).multiplyScalar(hs), 5, 14, SW_PART.gem)
  // crossguard
  addGuard(B, L, hs, low ? 24 : 36)
  // chappe (central plate) holding the hilt gem on both faces
  const outline: Array<[number, number]> = [[0, 0.044], [0.022, 0.016], [0.031, -0.003], [0.012, -0.024], [0, -0.031], [-0.012, -0.024], [-0.031, -0.003], [-0.022, 0.016]]
  for (const o of outline) {
    o[0] *= hs
    o[1] *= hs
  }
  addPrism(B, outline, [[0.8, 0.0128 * hs], [1, 0.0085 * hs], [1, -0.0085 * hs], [0.8, -0.0128 * hs]], new Vector3(0, gy, 0), SW_PART.gold)
  addEllipsoid(B, new Vector3(0, gy + 0.004 * hs, 0), new Vector3(0.0118, 0.0152, 0.0172).multiplyScalar(hs), 7, 14, SW_PART.gem)
  // fallen-form spikes
  const sp = (x: number, y: number, z: number, dx: number, dy: number, dz: number, len: number, r: number) =>
    addSpike(B, new Vector3(x, y, z), new Vector3(dx, dy, dz), len, r)
  for (const sx of [-1, 1]) {
    sp(sx * 0.118 * hs, gy - 0.03 * hs, 0, sx * 0.55, -0.85, 0, 0.075, 0.0075)
    sp(sx * 0.04 * hs, gy + 0.012, 0, sx * 0.28, 1, 0, 0.065, 0.0065)
    sp(sx * 0.075 * hs, gy - 0.012, 0, sx * 0.2, -1, 0, 0.04, 0.005)
    sp(sx * 0.024, L.bladeY0 + 0.075, 0, sx * 0.8, 0.6, 0, 0.034, 0.0062)
  }
  for (const [t, sx] of [[0.27, 1], [0.38, -1], [0.5, 1], [0.62, -1], [0.72, 1]] as const) {
    const w = bladeHalfWidth(t) * 1.16
    sp(sx * w, L.bladeY0 + t * L.bladeLen, 0, sx * 0.86, 0.5, 0, 0.026 * (1.1 - t * 0.5), 0.0045)
  }
  sp(0, -0.15 * hs, 0, 0, -1, 0, 0.045, 0.0085)
  sp(0, -0.121 * hs, 0.012, 0, -0.2, 1, 0.022, 0.005)
  sp(0, -0.121 * hs, -0.012, 0, -0.2, -1, 0.022, 0.005)
  return B.build()
}

export function buildScabbardGeometry(L: SwordLayout, quality: string): BufferGeometry {
  const B = new Builder()
  const rows = quality === 'low' ? 26 : 40
  const seg = 14
  const y0 = L.guardY + 0.034 * L.hs
  const len = L.tipY - y0 + 0.014
  const base = B.count
  const p = new Vector3()
  const n = new Vector3()
  const ringW: number[] = []
  for (let i = 0; i <= rows; i++) {
    const t = i / rows
    const y = y0 + t * len
    const tb = (y - L.bladeY0) / L.bladeLen
    const end = t > 0.86 ? Math.sqrt(Math.max(0, 1 - ((t - 0.86) / 0.14) ** 2)) : 1
    const flare = 1 + 0.12 * (1 - smooth(0.0, 0.06, t))
    const hw = (0.0265 * (1 - 0.28 * Math.min(tb, 1)) * 1.06 + 0.0078) * (0.25 + 0.75 * end) * flare
    const hz = (0.0062 * (1 - 0.45 * Math.min(tb, 1)) + 0.0062) * (0.3 + 0.7 * end) * flare
    ringW.push(hw)
    for (let s = 0; s <= seg; s++) {
      const th = (s / seg) * Math.PI * 2
      const c = Math.cos(th)
      const sn = Math.sin(th)
      const closeR = t >= 1 ? 0 : 1
      p.set(c * hw * closeR, y, sn * hz * closeR)
      n.set(c / hw, 0, sn / hz).normalize()
      if (t > 0.86) n.y = -0.6 * (t - 0.86) / 0.14
      n.normalize()
      B.v(p, n, SW_PART.scabbard, t, c)
    }
  }
  for (let i = 0; i < rows; i++) {
    for (let s = 0; s < seg; s++) {
      const a = base + i * (seg + 1) + s
      B.quad(a, a + 1, a + seg + 2, a + seg + 1)
    }
  }
  // throat cap (gold)
  n.set(0, 1, 0)
  const hw0 = ringW[0]
  const hz0 = (0.0062 + 0.0062) * 1.12
  const cv = B.v(p.set(0, y0, 0), n, SW_PART.gold, 0, 0)
  const first = B.count
  for (let s = 0; s <= seg; s++) {
    const th = (s / seg) * Math.PI * 2
    B.v(p.set(Math.cos(th) * hw0, y0, Math.sin(th) * hz0), n, SW_PART.gold, 0, 0)
  }
  for (let s = 0; s < seg; s++) B.tri(cv, first + s, first + s + 1)
  return B.build()
}

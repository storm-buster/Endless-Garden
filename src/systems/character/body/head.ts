import { BufferAttribute, BufferGeometry, SphereGeometry, Vector3 } from 'three'
import type { PartContext } from '../types'
import { rigidSkin } from '../rig'
import { ringGrid, smoothstep, warpSamples } from './mesh'

/**
 * Sculpted anime head: a lat-long grid around the head centre whose rays are projected onto a
 * smooth implicit head (cranium kept on the profile ellipsoid, soft brow, cheeks flowing into a
 * V jaw with a small pointed chin, fine nose, nearly flat mouth with a slight lip volume).
 * All face numbers are in a normalised frame (metres relative to the head centre, divided by
 * `s`), so both genders share the code.
 *
 * Eyes, lids, lashes, brows, mouth line, blush and marks are PAINTED by the face shader. The
 * eye region is therefore a smooth, gently flattened (slightly recessed) plane around each rig
 * eye centre, large enough for a ~0.034 m wide anime eye: no sockets, no lid bulges.
 */
export interface FaceFrame {
  c: Vector3
  s: number
  /** right eye centre, normalised (x > 0) */
  eye: Vector3
  /** eyeball radius, normalised (legacy, eyeballs now sit hidden behind the skin) */
  r: number
  /** legacy almond (half width, upper / lower height, tilt), normalised */
  w: number
  hu: number
  hl: number
  tilt: number
  female: boolean
  /** half width of the flat painted-eye area (normalised; opening ~2x this wide) */
  eyeHalfW: number
  /** z of the eye-region surface at the eye centre (normalised) */
  eyeSurfZ: number
  /** outward yaw of the eye-region plane (rad) */
  eyeYaw: number
  /** brow ridge centre line height (normalised) */
  browY: number
  /** nose tip (normalised, x = 0) */
  noseTip: Vector3
  /** centre of the (painted) mouth line on the surface (normalised, x = 0) */
  mouth: Vector3
  /** half width of the mouth line (normalised) */
  mouthHalfW: number
  /** lowest front point of the chin (normalised, x = 0) */
  chin: Vector3
  /** earring attachment points on the ear lobes, MODEL space (L = -X, R = +X) */
  lobeL: Vector3
  lobeR: Vector3
}

export const MORPHS = ['blink', 'smile', 'stern', 'browRaise', 'mouthOpen'] as const

/** per-gender sculpt numbers (normalised head frame) */
interface Sculpt {
  mass: number[]
  jaw: number[]
  chin: number[]
  cheek: number[]
  brow: number[]
  bridge: number[]
  tip: number[]
  ala: number[]
  lipU: number[]
  lipL: number[]
  eyeHalfW: number
  eyeDepth: number
  eyeYaw: number
  mouthY: number
  mouthHalfW: number
}

// centre xyz, radii xyz, blend k | capsule a xyz, b xyz, r, k
// mass: centre xyz, radii xyz, k, V taper amount, taper y0 .. y1, forward shear of the chin end
const MALE: Sculpt = {
  mass: [0, -0.032, -0.029, 0.054, 0.06, 0.056, 0.018, 0.5, -0.035, -0.093, 0.011],
  jaw: [0.047, -0.052, 0.004, 0.006, -0.087, -0.06, 0.0068, 0.012],
  chin: [0, -0.0805, -0.0634, 0.0092, 0.0102, 0.0118, 0.012],
  cheek: [0.035, -0.021, -0.055, 0.023, 0.02, 0.0185, 0.014],
  brow: [0, 0.021, -0.067, 0.046, 0.0105, 0.0165, 0.012],
  bridge: [0, 0.004, -0.0815, 0, -0.0255, -0.0915, 0.0031, 0.006],
  tip: [0, -0.0283, -0.0925, 0.005, 0.0047, 0.0052, 0.004],
  ala: [0.0058, -0.0322, -0.0862, 0.0037, 0.0031, 0.0037, 0.004],
  lipU: [0, -0.0488, -0.0778, 0.0135, 0.0042, 0.0075, 0.005],
  lipL: [0, -0.0566, -0.0772, 0.0115, 0.0046, 0.0075, 0.005],
  eyeHalfW: 0.0168,
  eyeDepth: 0.0128,
  eyeYaw: 0.36,
  mouthY: -0.0525,
  mouthHalfW: 0.0165,
}
const FEMALE: Sculpt = {
  mass: [0, -0.0305, -0.028, 0.051, 0.057, 0.054, 0.02, 0.52, -0.033, -0.088, 0.0105],
  jaw: [0.044, -0.05, 0.002, 0.005, -0.083, -0.058, 0.0052, 0.016],
  chin: [0, -0.077, -0.0607, 0.0076, 0.0096, 0.011, 0.012],
  cheek: [0.034, -0.021, -0.054, 0.022, 0.02, 0.019, 0.016],
  brow: [0, 0.021, -0.066, 0.044, 0.01, 0.016, 0.012],
  bridge: [0, 0.002, -0.081, 0, -0.0245, -0.0895, 0.0026, 0.006],
  tip: [0, -0.027, -0.0905, 0.0043, 0.0042, 0.0047, 0.004],
  ala: [0.0051, -0.0308, -0.0848, 0.0032, 0.0027, 0.0032, 0.004],
  lipU: [0, -0.0455, -0.0755, 0.0128, 0.0048, 0.0078, 0.005],
  lipL: [0, -0.0533, -0.075, 0.011, 0.0054, 0.0078, 0.005],
  eyeHalfW: 0.0178,
  eyeDepth: 0.0126,
  eyeYaw: 0.35,
  mouthY: -0.049,
  mouthHalfW: 0.0155,
}

function sculptOf(f: { female: boolean }): Sculpt {
  return f.female ? FEMALE : MALE
}

export function faceFrame(ctx: PartContext): FaceFrame {
  const h = ctx.profile.head
  const c = new Vector3(h.center[0], h.center[1], h.center[2])
  const s = h.radii[1] / 0.112
  const eye = ctx.rig.rest.eyeR.clone().sub(c).divideScalar(s)
  const female = ctx.gender === 'female'
  const S = female ? FEMALE : MALE
  const f: FaceFrame = {
    c,
    s,
    eye,
    r: 0.0125,
    w: female ? 0.0123 : 0.012,
    hu: female ? 0.0074 : 0.0061,
    hl: female ? 0.0043 : 0.0036,
    tilt: female ? 0.0017 : 0.001,
    female,
    eyeHalfW: S.eyeHalfW,
    eyeSurfZ: eye.z - S.eyeDepth,
    eyeYaw: S.eyeYaw,
    browY: eye.y + S.brow[1],
    noseTip: new Vector3(),
    mouth: new Vector3(),
    mouthHalfW: S.mouthHalfW,
    chin: new Vector3(),
    lobeL: new Vector3(),
    lobeR: new Vector3(),
  }
  // landmarks on the sculpted surface (rays from the head centre)
  const at = (y: number, out: Vector3) => {
    // straight-ahead search at height y: march from the front toward the back
    let z = -0.14
    while (z < 0 && headSdf(f, 0, y, z) > 0) z += 0.0005
    out.set(0, y, z)
  }
  at(S.tip[1] - 0.0005, f.noseTip)
  at(S.mouthY, f.mouth)
  // chin: lowest point of the front midline
  {
    let best = new Vector3(0, 0, 0)
    for (let k = 0; k <= 60; k++) {
      const a = 2.2 + (k / 60) * 0.7
      const dx = 0
      const dy = Math.cos(a)
      const dz = -Math.sin(a)
      const t = project(f, dx, dy, dz)
      if (dy * t < best.y && dz * t < -0.055) best = new Vector3(0, dy * t, dz * t)
    }
    f.chin.copy(best)
  }
  const lobe = earLobe(f)
  f.lobeR.set(lobe.x, lobe.y, lobe.z).multiplyScalar(s).add(c)
  f.lobeL.set(-lobe.x, lobe.y, lobe.z).multiplyScalar(s).add(c)
  return f
}

function sdEll(x: number, y: number, z: number, cx: number, cy: number, cz: number, rx: number, ry: number, rz: number): number {
  const px = x - cx
  const py = y - cy
  const pz = z - cz
  const ax = px / rx
  const ay = py / ry
  const az = pz / rz
  const k0 = Math.sqrt(ax * ax + ay * ay + az * az)
  const bx = px / (rx * rx)
  const by = py / (ry * ry)
  const bz = pz / (rz * rz)
  const k1 = Math.sqrt(bx * bx + by * by + bz * bz)
  return k1 > 1e-9 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry, rz)
}

function sdE(x: number, y: number, z: number, p: number[], dy = 0): number {
  return sdEll(x, y, z, p[0], p[1] + dy, p[2], p[3], p[4], p[5])
}

function sdCap(x: number, y: number, z: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): number {
  const abx = bx - ax
  const aby = by - ay
  const abz = bz - az
  const l2 = abx * abx + aby * aby + abz * abz
  let t = ((x - ax) * abx + (y - ay) * aby + (z - az) * abz) / l2
  t = Math.min(1, Math.max(0, t))
  const dx = x - (ax + abx * t)
  const dy = y - (ay + aby * t)
  const dz = z - (az + abz * t)
  return Math.sqrt(dx * dx + dy * dy + dz * dz) - r
}

function smin(a: number, b: number, k: number): number {
  const h = Math.max(k - Math.abs(a - b), 0) / k
  return Math.min(a, b) - h * h * k * 0.25
}

/** legacy almond eye opening: upper / lower lid curve (relative to the eye centre y) */
export function almondCurves(f: FaceFrame, X: number, out: { u: number; up: number; lo: number }): void {
  const u = (X - f.eye.x) / f.w
  const uc = Math.min(1, Math.max(-1, u))
  const b = Math.max(0, 1 - uc * uc)
  out.u = u
  out.up = f.tilt * uc + f.hu * Math.pow(b, 0.55) * (1 - 0.15 * uc)
  out.lo = f.tilt * uc - f.hl * Math.pow(b, 0.8) * (1 + 0.1 * uc)
}

function headSdf(f: FaceFrame, x: number, y: number, z: number): number {
  const X = Math.abs(x)
  const S = sculptOf(f)
  const e = f.eye
  // cranium: stays on the profile ellipsoid (hair of the outfits is built on it)
  // (below the ears, in front of the neck, it narrows a little toward the jaw)
  const ct = 1 - 0.14 * smoothstep(-0.03, -0.085, y) * smoothstep(0.045, -0.005, z)
  let d = sdEll(X / ct, y, z, 0, 0.008, 0.006, 0.0785, 0.106, 0.091) * ct
  // soft brow ridge
  d = smin(d, sdE(x, y, z, S.brow, e.y), S.brow[6])
  // lower face: one mass whose width tapers into a V (cheeks flow into the jaw), jaw line, chin
  const M = S.mass
  const tap = 1 - M[7] * smoothstep(M[8], M[9], y)
  const shear = M[10] * smoothstep(M[8], M[9], y)
  d = smin(d, sdEll(X / tap, y, z + shear, M[0], M[1], M[2], M[3], M[4], M[5]) * (0.5 + 0.5 * tap), M[6])
  d = smin(d, sdE(X, y, z, S.cheek), S.cheek[6])
  const J = S.jaw
  d = smin(d, sdCap(X, y, z, J[0], J[1], J[2], J[3], J[4], J[5], J[6]), J[7])
  d = smin(d, sdE(x, y, z, S.chin), S.chin[6])
  // fine nose: narrow bridge, small tip, barely-there wings
  const B = S.bridge
  d = smin(d, sdCap(x, y, z, B[0], B[1], B[2], B[3], B[4], B[5], B[6]), B[7])
  d = smin(d, sdE(x, y, z, S.tip), S.tip[6])
  d = smin(d, sdE(X, y, z, S.ala), S.ala[6])
  // nearly flat mouth with a slight lip volume
  d = smin(d, sdE(x, y, z, S.lipU), S.lipU[6])
  d = smin(d, sdE(x, y, z, S.lipL), S.lipL[6])
  // eye region: blend toward a gently flattened plane through a point just in front of the
  // rig eye centre (yawed outward), for big painted anime eyes
  const ex = X - e.x
  const ey = y - e.y
  const sx = ex > 0 ? S.eyeHalfW + 0.0062 : S.eyeHalfW + 0.0075
  const ux = ex / sx
  const uy = ey / 0.0148
  const u2x = ux * ux
  const u2y = uy * uy
  const m = Math.exp(-(u2x * u2x * u2x + u2y * u2y * u2y)) * smoothstep(-0.045, -0.062, z)
  if (m > 1e-4) {
    const sa = Math.sin(S.eyeYaw)
    const ca = Math.cos(S.eyeYaw)
    const pz = e.z - S.eyeDepth
    // signed distance to the plane (positive in front of it)
    const dp = ex * sa - (z - pz) * ca
    d += (dp - d) * m
  }
  return d
}

/** outermost crossing of the ray (from the head centre) with the implicit head */
function project(f: FaceFrame, dx: number, dy: number, dz: number): number {
  const step = 0.0018
  let t = 0.135
  let prev = t
  while (t > 0.01) {
    if (headSdf(f, dx * t, dy * t, dz * t) < 0) break
    prev = t
    t -= step
  }
  let lo = t
  let hi = prev
  for (let i = 0; i < 16; i++) {
    const m = (lo + hi) * 0.5
    if (headSdf(f, dx * m, dy * m, dz * m) < 0) lo = m
    else hi = m
  }
  return (lo + hi) * 0.5
}

function gauss(x: number): number {
  return Math.exp(-x * x)
}

/** head + ears, rigid on the head bone, with relative morph deltas (MORPHS order) */
export function buildHeadGeometry(ctx: PartContext, f: FaceFrame, q: number): BufferGeometry {
  const S = sculptOf(f)
  const cols = Math.max(40, Math.round(88 * q))
  const rows = Math.max(28, Math.round(62 * q))
  const thetas = warpSamples(cols, -Math.PI / 2, (Math.PI * 3) / 2, (a) => 0.9 + 5.5 * gauss((a - Math.PI / 2) / 0.62) + 1.2 * gauss((a - Math.PI / 2) / 1.2), true)
  const phis = warpSamples(
    rows,
    0.12,
    Math.PI - 0.1,
    (a) => 0.75 + 3.6 * gauss((a - 1.6) / 0.4) + 1.6 * gauss((a - 2.12) / 0.3) + 1.1 * gauss((a - 2.5) / 0.22),
    false,
  )
  const n = rows * cols
  const open = new Float32Array(n * 3)
  for (let i = 0; i < rows; i++) {
    const ph = phis[i]
    const sp = Math.sin(ph)
    const cp = Math.cos(ph)
    for (let j = 0; j < cols; j++) {
      const th = thetas[j]
      const dx = sp * Math.cos(th)
      const dy = cp
      const dz = -sp * Math.sin(th)
      const k = (i * cols + j) * 3
      const t = project(f, dx, dy, dz)
      open[k] = dx * t
      open[k + 1] = dy * t
      open[k + 2] = dz * t
    }
  }
  const g = ringGrid({
    rows,
    cols,
    capStart: true,
    capEnd: true,
    fn: (i, j, out) => {
      const k = (i * cols + j) * 3
      out.set(open[k], open[k + 1], open[k + 2]).multiplyScalar(f.s).add(f.c)
    },
  })
  // morph deltas (model metres). Painted features follow the skin (vChLocal = bind pose).
  const total = g.getAttribute('position').count
  const morph = MORPHS.map(() => new Float32Array(total * 3))
  const p = new Vector3()
  const my = S.mouthY
  const mw = S.mouthHalfW
  for (let v = 0; v < n; v++) {
    const k = v * 3
    p.set(open[k], open[k + 1], open[k + 2])
    const X = Math.abs(p.x)
    const sx = Math.sign(p.x) || 1
    const front = smoothstep(-0.03, -0.065, p.z)
    // [0] blink: painted in the shader, no geometry
    // [1] smile: mouth corners up/back, cheeks lift a little
    const mc = gauss((X - mw) / 0.009) * gauss((p.y - my) / 0.008) * front
    const ck = gauss(Math.hypot((X - 0.033) / 0.015, (p.y + 0.027) / 0.012)) * front
    morph[1][k] = sx * 0.0008 * mc * f.s
    morph[1][k + 1] = (0.0018 * mc + 0.0011 * ck) * f.s
    morph[1][k + 2] = (0.0009 * mc - 0.0005 * ck) * f.s
    // [2] stern: brow region down and inward, mouth corners slightly down
    const inner = 1 - smoothstep(0.012, 0.045, X)
    const bm = gauss((X - 0.026) / 0.017) * gauss((p.y - f.browY) / 0.009) * front
    morph[2][k] = -sx * 0.0008 * bm * inner * f.s
    morph[2][k + 1] = (-0.0016 * bm * (0.5 + 0.5 * inner) - 0.0007 * mc) * f.s
    morph[2][k + 2] = -0.0004 * bm * f.s
    // [3] brow raise
    const br = gauss((X - 0.03) / 0.02) * gauss((p.y - f.browY) / 0.012) * front
    morph[3][k + 1] = 0.0024 * br * f.s
    // [4] mouth open: gentle jaw drop below the mouth line, lower lip follows
    const below = smoothstep(my - 0.002, my - 0.011, p.y) * smoothstep(0.066, 0.03, X) * smoothstep(0.035, -0.04, p.z)
    const lip = gauss(X / 0.016) * gauss((p.y - my + 0.005) / 0.005) * front
    morph[4][k + 1] = (-0.004 * below - 0.0008 * lip) * f.s
    morph[4][k + 2] = 0.0012 * below * f.s
  }
  g.userData.morph = morph
  const ears = buildEars(f, q)
  const merged = mergeSimple([g, ears])
  rigidSkin(merged, ctx.rig, 'head')
  return merged
}

/** ear shape: local point (normalised head frame, right side) for ring row v (0 top .. 1 bottom), angle a */
const EAR = { cx: 0.0745, cy: -0.012, cz: 0.012, h: 0.029, tilt: 0.22, flare: 0.3 }
function earPoint(v: number, a: number, out: Vector3): Vector3 {
  const ph = v * Math.PI
  const sy = Math.cos(ph)
  const r = Math.sin(ph)
  const ly = sy * EAR.h
  // wider helix at the top, narrower lobe
  const lz = Math.cos(a) * r * (0.0142 + 0.0042 * sy) + 0.004 * Math.max(0, sy)
  let lx = Math.sin(a) * r * 0.0058
  // concha: the outer face is flattened in the middle, the rim (helix) stays
  if (lx > 0) lx *= 1 - 0.6 * smoothstep(0.9, 0.3, r)
  lx += 0.004 * (1 - r)
  const y2 = ly * Math.cos(EAR.tilt) - lz * Math.sin(EAR.tilt)
  const z2 = ly * Math.sin(EAR.tilt) + lz * Math.cos(EAR.tilt)
  // flare: rotate about a vertical axis through the lobe so the back / top edge stands off the head
  const zp = -EAR.h * Math.sin(EAR.tilt)
  const dz = z2 - zp
  const cb = Math.cos(EAR.flare)
  const sb = Math.sin(EAR.flare)
  const x3 = lx * cb + dz * sb
  const z3 = zp + dz * cb - lx * sb
  return out.set(EAR.cx + x3, EAR.cy + y2, EAR.cz + z3)
}

/** lobe point where earrings attach (normalised, right side): just above the lobe tip, on the outer face */
function earLobe(f: FaceFrame): Vector3 {
  void f
  const p = earPoint(0.9, Math.PI / 2, new Vector3())
  return p
}

function buildEars(f: FaceFrame, q: number): BufferGeometry {
  const parts: BufferGeometry[] = []
  const rows = Math.max(10, Math.round(14 * q))
  const cols = Math.max(12, Math.round(18 * q))
  const tmp = new Vector3()
  for (const side of [1, -1]) {
    const ear = ringGrid({
      rows,
      cols,
      capStart: true,
      capEnd: true,
      fn: (i, j, out) => {
        earPoint((i + 0.5) / rows, (j / cols) * Math.PI * 2, tmp)
        out.set(side * tmp.x, tmp.y, tmp.z).multiplyScalar(f.s).add(f.c)
      },
    })
    const total = ear.getAttribute('position').count
    ear.userData.morph = MORPHS.map(() => new Float32Array(total * 3))
    parts.push(ear)
  }
  return mergeSimple(parts)
}

/** merge position/normal/index (+ userData.morph) */
function mergeSimple(list: BufferGeometry[]): BufferGeometry {
  let nv = 0
  let ni = 0
  for (const g of list) {
    nv += g.getAttribute('position').count
    ni += g.getIndex()!.count
  }
  const pos = new Float32Array(nv * 3)
  const nrm = new Float32Array(nv * 3)
  const idx = new Uint32Array(ni)
  const morph = MORPHS.map(() => new Float32Array(nv * 3))
  let ov = 0
  let oi = 0
  for (const g of list) {
    const c = g.getAttribute('position').count
    pos.set(g.getAttribute('position').array as Float32Array, ov * 3)
    nrm.set(g.getAttribute('normal').array as Float32Array, ov * 3)
    const src = g.getIndex()!.array
    for (let k = 0; k < src.length; k++) idx[oi + k] = src[k] + ov
    const m = g.userData.morph as Float32Array[] | undefined
    if (m) for (let t = 0; t < morph.length; t++) morph[t].set(m[t], ov * 3)
    ov += c
    oi += src.length
    g.dispose()
  }
  const out = new BufferGeometry()
  out.setAttribute('position', new BufferAttribute(pos, 3))
  out.setAttribute('normal', new BufferAttribute(nrm, 3))
  out.setIndex(new BufferAttribute(idx, 1))
  out.userData.morph = morph
  return out
}

/**
 * Both eyeballs (left first), each rigid on its eye bone. The eyes are painted on the skin now;
 * the balls are kept (same API) but sit slightly smaller and further back so they stay hidden
 * behind the flattened eye region under any gaze rotation.
 */
export function buildEyeGeometry(ctx: PartContext, f: FaceFrame, q: number): BufferGeometry {
  const ws = Math.max(14, Math.round(24 * q))
  const hs = Math.max(10, Math.round(16 * q))
  const list: BufferGeometry[] = []
  const rad = f.r * f.s * 0.82
  const back = 0.002 * f.s
  for (const name of ['eyeL', 'eyeR'] as const) {
    const s = new SphereGeometry(rad, ws, hs)
    // pole toward -Z (the iris), slight corneal bulge
    s.rotateX(-Math.PI / 2)
    const pos = s.getAttribute('position')
    const v = new Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i)
      const fr = Math.max(0, -v.z / rad)
      const bulge = 1 + 0.07 * smoothstep(0.78, 1.0, fr)
      v.multiplyScalar(bulge).add(ctx.rig.rest[name])
      v.z += back
      pos.setXYZ(i, v.x, v.y, v.z)
    }
    s.computeVertexNormals()
    rigidSkin(s, ctx.rig, name)
    list.push(s)
  }
  // merge (with skinning)
  let nv = 0
  let ni = 0
  for (const g of list) {
    nv += g.getAttribute('position').count
    ni += g.getIndex()!.count
  }
  const pos = new Float32Array(nv * 3)
  const nrm = new Float32Array(nv * 3)
  const si = new Uint16Array(nv * 4)
  const sw = new Float32Array(nv * 4)
  const idx = new Uint32Array(ni)
  let ov = 0
  let oi = 0
  for (const g of list) {
    const c = g.getAttribute('position').count
    pos.set(g.getAttribute('position').array as Float32Array, ov * 3)
    nrm.set(g.getAttribute('normal').array as Float32Array, ov * 3)
    si.set(g.getAttribute('skinIndex').array as Uint16Array, ov * 4)
    sw.set(g.getAttribute('skinWeight').array as Float32Array, ov * 4)
    const src = g.getIndex()!.array
    for (let k = 0; k < src.length; k++) idx[oi + k] = src[k] + ov
    ov += c
    oi += src.length
    g.dispose()
  }
  const out = new BufferGeometry()
  out.setAttribute('position', new BufferAttribute(pos, 3))
  out.setAttribute('normal', new BufferAttribute(nrm, 3))
  out.setAttribute('skinIndex', new BufferAttribute(si, 4))
  out.setAttribute('skinWeight', new BufferAttribute(sw, 4))
  out.setIndex(new BufferAttribute(idx, 1))
  return out
}

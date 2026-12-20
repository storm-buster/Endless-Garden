import { BufferAttribute, BufferGeometry, SphereGeometry, Vector3 } from 'three'
import type { PartContext } from '../types'
import { rigidSkin } from '../rig'
import { ringGrid, smoothstep, warpSamples } from './mesh'

/**
 * Sculpted head: a lat-long grid around the head centre whose rays are projected onto a
 * smooth implicit head (cranium, brow, cheekbones, jaw, chin, nose, lips, eye sockets,
 * eyelids draped over the eyeballs). All face numbers are in a normalised male frame
 * (metres relative to the head centre, divided by `s`), so both genders share them.
 *
 * The eye opening is the almond where the lid shell is cut away; inside it the skin sits
 * just behind the eyeball (deeper toward the lower lid), so the blink morph (skin moved
 * onto the lid shell) sweeps from the upper lid down.
 */
export interface FaceFrame {
  c: Vector3
  s: number
  /** right eye centre, normalised (x > 0) */
  eye: Vector3
  /** eyeball radius, normalised */
  r: number
  w: number
  hu: number
  hl: number
  tilt: number
  female: boolean
}

export const MORPHS = ['blink', 'smile', 'stern', 'browRaise', 'mouthOpen'] as const

export function faceFrame(ctx: PartContext): FaceFrame {
  const h = ctx.profile.head
  const c = new Vector3(h.center[0], h.center[1], h.center[2])
  const s = h.radii[1] / 0.112
  const eye = ctx.rig.rest.eyeR.clone().sub(c).divideScalar(s)
  const female = ctx.gender === 'female'
  return {
    c,
    s,
    eye,
    r: 0.0125,
    w: female ? 0.0123 : 0.012,
    hu: female ? 0.0074 : 0.0061,
    hl: female ? 0.0043 : 0.0036,
    tilt: female ? 0.0017 : 0.001,
    female,
  }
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
function smax(a: number, b: number, k: number): number {
  return -smin(-a, -b, k)
}

/** almond eye opening: returns upper / lower lid curve (relative to the eye centre y) */
export function almondCurves(f: FaceFrame, X: number, out: { u: number; up: number; lo: number }): void {
  const u = (X - f.eye.x) / f.w
  const uc = Math.min(1, Math.max(-1, u))
  const b = Math.max(0, 1 - uc * uc)
  out.u = u
  out.up = f.tilt * uc + f.hu * Math.pow(b, 0.55) * (1 - 0.15 * uc)
  out.lo = f.tilt * uc - f.hl * Math.pow(b, 0.8) * (1 + 0.1 * uc)
}

const AL = { u: 0, up: 0, lo: 0 }
function almondSd(f: FaceFrame, X: number, y: number): number {
  almondCurves(f, X, AL)
  const v = y - f.eye.y
  return Math.max(v - AL.up, AL.lo - v, (Math.abs(AL.u) - 1) * f.w * 0.6)
}

function headSdf(f: FaceFrame, x: number, y: number, z: number, closed: boolean): number {
  const X = Math.abs(x)
  const fem = f.female
  let d = sdEll(x, y, z, 0, 0.008, 0.006, 0.0785, 0.106, 0.091)
  d = smin(d, sdEll(x, y, z, 0, 0.016, -0.07, 0.048, 0.011, 0.0195), 0.016)
  d = smin(d, sdEll(x, y, z, 0, -0.043, -0.033, fem ? 0.05 : 0.053, fem ? 0.055 : 0.057, 0.055), 0.02)
  d = smin(d, sdEll(X, y, z, 0.034, -0.024, -0.062, 0.022, 0.016, 0.017), 0.014)
  d = smin(d, sdCap(X, y, z, fem ? 0.047 : 0.051, -0.063, 0.0, 0.012, fem ? -0.088 : -0.091, -0.069, fem ? 0.009 : 0.0105), fem ? 0.03 : 0.02)
  d = smin(d, sdEll(x, y, z, 0, fem ? -0.082 : -0.085, -0.073, fem ? 0.015 : 0.018, 0.015, 0.016), 0.012)
  // nose
  d = smin(d, sdCap(x, y, z, 0, 0.004, -0.083, 0, fem ? -0.027 : -0.029, fem ? -0.097 : -0.0985, fem ? 0.0044 : 0.0054), 0.007)
  d = smin(d, sdEll(x, y, z, 0, fem ? -0.029 : -0.031, fem ? -0.0975 : -0.099, fem ? 0.0062 : 0.0074, 0.0066, 0.0072), 0.004)
  d = smin(d, sdEll(X, y, z, 0.0086, -0.037, -0.092, 0.0056, 0.0048, 0.0058), 0.003)
  // lips
  d = smin(d, sdEll(x, y, z, 0, -0.0505, fem ? -0.0862 : -0.0852, 0.019, fem ? 0.0056 : 0.0046, 0.0085), 0.006)
  d = smin(d, sdEll(x, y, z, 0, -0.0612, fem ? -0.085 : -0.0842, 0.016, fem ? 0.0062 : 0.0054, 0.0085), 0.006)
  d = smax(d, -sdEll(x, y, z, 0, -0.056, -0.096, 0.02, 0.0009, 0.008), 0.0015)
  // eye socket + lid shell over the eyeball
  const e = f.eye
  d = smax(d, -sdEll(X, y, z, e.x, e.y + 0.001, e.z - 0.01, 0.0185, 0.0145, 0.018), 0.006)
  const ex = X - e.x
  const ey = y - e.y
  const ez = z - e.z
  let dl = Math.sqrt(ex * ex + ey * ey + ez * ez) - (f.r + 0.0012)
  if (!closed) dl = smax(dl, -almondSd(f, X, y), 0.0006)
  d = smin(d, dl, 0.004)
  return d
}

/** outermost crossing of the ray (from the head centre) with the implicit head */
function project(f: FaceFrame, dx: number, dy: number, dz: number, closed: boolean): number {
  const step = 0.0022
  let t = 0.135
  let prev = t
  while (t > 0.01) {
    if (headSdf(f, dx * t, dy * t, dz * t, closed) < 0) break
    prev = t
    t -= step
  }
  let lo = t
  let hi = prev
  for (let i = 0; i < 14; i++) {
    const m = (lo + hi) * 0.5
    if (headSdf(f, dx * m, dy * m, dz * m, closed) < 0) lo = m
    else hi = m
  }
  return (lo + hi) * 0.5
}

/** far intersection of the ray with a sphere around the eye; -1 when missed */
function eyeHit(f: FaceFrame, dx: number, dy: number, dz: number, rad: number): number {
  const e = f.eye
  const ex = dx < 0 ? -e.x : e.x
  const b = ex * dx + e.y * dy + e.z * dz
  const c = ex * ex + e.y * e.y + e.z * e.z - rad * rad
  const disc = b * b - c
  if (disc <= 0) return -1
  return b + Math.sqrt(disc)
}

function gauss(x: number): number {
  return Math.exp(-x * x)
}

export interface HeadBuild {
  geometry: BufferGeometry
}

/** head + ears, rigid on the head bone, with relative morph deltas (MORPHS order) */
export function buildHeadGeometry(ctx: PartContext, f: FaceFrame, q: number): BufferGeometry {
  const cols = Math.max(40, Math.round(88 * q))
  const rows = Math.max(28, Math.round(62 * q))
  const thetas = warpSamples(cols, -Math.PI / 2, (Math.PI * 3) / 2, (a) => 0.9 + 5.5 * gauss((a - Math.PI / 2) / 0.62) + 1.2 * gauss((a - Math.PI / 2) / 1.2), true)
  const phis = warpSamples(rows, 0.12, Math.PI - 0.1, (a) => 0.8 + 4.2 * gauss((a - 1.6) / 0.42) + 1.6 * gauss((a - 2.15) / 0.35), false)
  const n = rows * cols
  const open = new Float32Array(n * 3)
  const closed = new Float32Array(n * 3)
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
      let t = project(f, dx, dy, dz, false)
      let tc = t
      // eye region: inside the almond the skin sits behind the eyeball
      const tl = eyeHit(f, dx, dy, dz, f.r + 0.0012)
      if (tl > 0 && dz < 0) {
        const X = Math.abs(dx * tl)
        const y = dy * tl
        tc = project(f, dx, dy, dz, true)
        if (almondSd(f, X, y) < 0) {
          almondCurves(f, X, AL)
          const v = y - f.eye.y
          const k01 = Math.min(1, Math.max(0, (AL.up - v) / Math.max(1e-5, AL.up - AL.lo)))
          const ti = eyeHit(f, dx, dy, dz, f.r - (0.0004 + 0.0042 * k01))
          if (ti > 0) t = ti
        }
      }
      open[k] = dx * t
      open[k + 1] = dy * t
      open[k + 2] = dz * t
      closed[k] = dx * tc
      closed[k + 1] = dy * tc
      closed[k + 2] = dz * tc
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
  // morph deltas (model metres)
  const total = g.getAttribute('position').count
  const morph = MORPHS.map(() => new Float32Array(total * 3))
  const p = new Vector3()
  for (let v = 0; v < n; v++) {
    const k = v * 3
    morph[0][k] = (closed[k] - open[k]) * f.s
    morph[0][k + 1] = (closed[k + 1] - open[k + 1]) * f.s
    morph[0][k + 2] = (closed[k + 2] - open[k + 2]) * f.s
    p.set(open[k], open[k + 1], open[k + 2])
    const X = Math.abs(p.x)
    const sx = Math.sign(p.x) || 1
    const front = smoothstep(-0.03, -0.065, p.z)
    // smile: mouth corners up/back, cheeks lift, slight squint
    const mc = gauss((X - 0.02) / 0.009) * gauss((p.y + 0.056) / 0.008) * front
    const ck = gauss(Math.hypot((X - 0.032) / 0.014, (p.y + 0.03) / 0.012)) * front
    const ll = gauss(Math.hypot((X - f.eye.x) / 0.012, (p.y - f.eye.y + 0.009) / 0.004)) * front
    morph[1][k] = (sx * 0.0012 * mc) * f.s
    morph[1][k + 1] = (0.0026 * mc + 0.0013 * ck + 0.0007 * ll) * f.s
    morph[1][k + 2] = (0.0012 * mc - 0.0007 * ck) * f.s
    // stern: brows down and inward, mouth corners slightly down
    const inner = 1 - smoothstep(0.012, 0.045, X)
    const bm = gauss((X - 0.026) / 0.017) * gauss((p.y - f.eye.y - 0.016) / 0.009) * front
    morph[2][k] = -sx * 0.001 * bm * inner * f.s
    morph[2][k + 1] = (-0.0022 * bm * (0.5 + 0.5 * inner) - 0.001 * mc) * f.s
    morph[2][k + 2] = -0.0006 * bm * f.s
    // brow raise
    const br = gauss((X - 0.03) / 0.02) * gauss((p.y - f.eye.y - 0.019) / 0.012) * front
    morph[3][k + 1] = (0.003 * br) * f.s
    // mouth open: jaw drop below the lip line, lower lip parts
    const below = smoothstep(-0.0565, -0.0605, p.y) * smoothstep(0.065, 0.02, X) * smoothstep(0.03, -0.04, p.z)
    const lip = gauss(X / 0.018) * gauss((p.y + 0.062) / 0.006) * front
    morph[4][k + 1] = (-0.0075 * below - 0.0015 * lip) * f.s
    morph[4][k + 2] = 0.0022 * below * f.s
  }
  g.userData.morph = morph
  const ears = buildEars(f, q)
  const merged = mergeSimple([g, ears])
  rigidSkin(merged, ctx.rig, 'head')
  return merged
}

function buildEars(f: FaceFrame, q: number): BufferGeometry {
  const parts: BufferGeometry[] = []
  const rows = Math.max(8, Math.round(12 * q))
  const cols = Math.max(10, Math.round(16 * q))
  for (const side of [1, -1]) {
    const ear = ringGrid({
      rows,
      cols,
      capStart: true,
      capEnd: true,
      fn: (i, j, out) => {
        // flattened ellipsoid in the YZ plane, thickness along X
        const v = (i + 0.5) / rows
        const ph = v * Math.PI
        const a = (j / cols) * Math.PI * 2
        const sy = Math.cos(ph)
        const r = Math.sin(ph)
        let ly = sy * 0.029
        let lz = Math.cos(a) * r * (0.0145 + 0.004 * sy)
        let lx = Math.sin(a) * r * 0.0055
        // concha: dent on the outer face, rim stays
        const rim = Math.min(1, r * 1.25)
        if (lx > 0) lx -= 0.0035 * Math.pow(rim, 2) * smoothstep(0.95, 0.4, r) * 0
        if (lx > 0) lx *= 1 - 0.55 * smoothstep(0.9, 0.3, r)
        // lobe narrower, top leans back
        lz += 0.004 * Math.max(0, sy)
        ly += 0
        const tilt = 0.22
        const y2 = ly * Math.cos(tilt) - lz * Math.sin(tilt)
        const z2 = ly * Math.sin(tilt) + lz * Math.cos(tilt)
        out.set(side * (0.0745 + lx + 0.004 * (1 - r)), -0.012 + y2, 0.012 + z2)
        out.multiplyScalar(f.s).add(f.c)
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

/** both eyeballs (left first), each rigid on its eye bone */
export function buildEyeGeometry(ctx: PartContext, f: FaceFrame, q: number): BufferGeometry {
  const ws = Math.max(14, Math.round(24 * q))
  const hs = Math.max(10, Math.round(16 * q))
  const list: BufferGeometry[] = []
  for (const name of ['eyeL', 'eyeR'] as const) {
    const s = new SphereGeometry(f.r * f.s, ws, hs)
    // pole toward -Z (the iris), slight corneal bulge
    s.rotateX(-Math.PI / 2)
    const pos = s.getAttribute('position')
    const v = new Vector3()
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i)
      const fr = Math.max(0, -v.z / (f.r * f.s))
      const bulge = 1 + 0.07 * smoothstep(0.78, 1.0, fr)
      v.multiplyScalar(bulge).add(ctx.rig.rest[name])
      pos.setXYZ(i, v.x, v.y, v.z)
    }
    s.computeVertexNormals()
    const g = s.index ? s : s
    rigidSkin(g, ctx.rig, name)
    list.push(g)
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

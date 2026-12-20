import { Quaternion, Vector3 } from 'three'

/**
 * Pure helpers of the procedural animator (no allocations in the per-frame paths):
 * critically damped springs, the parametric gait (stride / cadence / foot cycle) and an
 * analytic two-bone IK solver working on world-space joint positions.
 */

export const clamp = (v: number, a: number, b: number): number => (v < a ? a : v > b ? b : v)
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t
export const fract = (x: number): number => x - Math.floor(x)
export function smoothstep(e0: number, e1: number, x: number): number {
  const t = clamp((x - e0) / (e1 - e0), 0, 1)
  return t * t * (3 - 2 * t)
}
/** smallest signed difference a - b of two angles */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % (Math.PI * 2)
  if (d > Math.PI) d -= Math.PI * 2
  if (d < -Math.PI) d += Math.PI * 2
  return d
}

/** Critically damped spring (exact integration, stable for any dt). omega ~ 4/settle-time. */
export class Spring {
  x: number
  v = 0
  constructor(x = 0) {
    this.x = x
  }
  update(target: number, omega: number, dt: number): number {
    const e = Math.exp(-omega * dt)
    const j0 = this.x - target
    const j1 = this.v + j0 * omega
    this.x = e * (j0 + j1 * dt) + target
    this.v = e * (this.v - j1 * omega * dt)
    return this.x
  }
  snap(x: number): void {
    this.x = x
    this.v = 0
  }
}

/** Under-damped spring (zeta < 1 overshoots: landings, energy pulses). Fixed sub-steps. */
export class BouncySpring {
  x = 0
  v = 0
  update(target: number, omega: number, zeta: number, dt: number): number {
    const n = Math.max(1, Math.ceil(dt / (1 / 240)))
    const h = dt / n
    for (let i = 0; i < n; i++) {
      const a = -omega * omega * (this.x - target) - 2 * zeta * omega * this.v
      this.v += a * h
      this.x += this.v * h
    }
    return this.x
  }
}

/** Deterministic PRNG (mulberry32). */
export function createRandom(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// ---------------------------------------------------------------------------------
// Parametric gait

/** walk -> run blend weight from horizontal speed (m/s) */
export const runWeight = (speed: number): number => smoothstep(2.1, 3.5, speed)
/** run -> sprint blend weight */
export const sprintWeight = (speed: number): number => smoothstep(5.0, 6.8, speed)

/**
 * Stride length (m, one full cycle = two steps) for a speed. Cadence = speed / stride, so
 * the planted foot moves backwards at exactly the body speed (no foot sliding).
 * `scale` = leg length / male leg length; `heavy` (0..1, Inverted World) = longer, slower strides.
 */
export function strideLength(speed: number, scale = 1, heavy = 0): number {
  const rw = runWeight(speed)
  // P4: ~9 % longer walking stride (1.9 m/s -> 1.80 m per cycle, ~126 steps/min) so the walk
  // reads as a walk; cadence = speed / stride keeps the stance foot locked to the ground
  const walk = clamp(0.36 + 0.76 * speed, 0.36, 1.9)
  const run = 1.15 + 0.47 * speed
  return lerp(walk, run, rw) * scale * (1 + 0.08 * heavy)
}

/** Fraction of the cycle a foot is on the ground. */
export function dutyFactor(speed: number): number {
  return lerp(lerp(0.62, 0.38, runWeight(speed)), 0.31, sprintWeight(speed))
}

export interface FootSample {
  /** stance (planted) */
  stance: boolean
  /** 0..1 progress inside the stance or the swing */
  s: number
  /** fore-aft position, -1 = front (contact) .. +1 = back (toe-off) */
  u: number
  /** swing height 0..1 */
  lift: number
}

/**
 * Normalised foot trajectory: phase 0 = heel strike (front), stance moves linearly back
 * (ground speed), swing returns with an eased arc. `peak` = swing progress of the highest
 * point (walk 0.45, run ~0.3: the heel kicks up behind).
 */
export function footCycle(phase: number, duty: number, peak: number, out: FootSample): FootSample {
  const p = fract(phase)
  if (p < duty) {
    out.stance = true
    out.s = p / duty
    out.u = -1 + 2 * out.s
    out.lift = 0
  } else {
    out.stance = false
    const s = (p - duty) / (1 - duty)
    out.s = s
    const e = s * s * (3 - 2 * s)
    out.u = 1 - 2 * e
    const k = Math.log(0.5) / Math.log(clamp(peak, 0.05, 0.95))
    out.lift = Math.sin(Math.PI * Math.pow(s, k))
  }
  return out
}

// ---------------------------------------------------------------------------------
// Two-bone IK (world space)

const _ab = new Vector3()
const _ac = new Vector3()
const _bc = new Vector3()
const _ba = new Vector3()
const _at = new Vector3()
const _ax = new Vector3()
const _c1 = new Vector3()
const _cr = new Vector3()
const _r0 = new Quaternion()
const _rw = new Quaternion()

function signedAngle(from: Vector3, to: Vector3, axis: Vector3): number {
  _cr.crossVectors(from, to)
  return Math.atan2(_cr.dot(axis), from.dot(to))
}

/**
 * Solves a two-bone chain a-b-c toward target t; the middle joint bends toward `pole`.
 * Outputs WORLD rotations: `rotA` applies to bone A (about a), `rotB` to bone B (about b,
 * before rotA). New world rotations: A' = rotA * A, B' = rotA * rotB * B.
 * Returns the reach (clamped target distance).
 */
export function solveTwoBone(a: Vector3, b: Vector3, c: Vector3, t: Vector3, pole: Vector3, rotA: Quaternion, rotB: Quaternion): number {
  const lab = _ab.subVectors(b, a).length()
  const lcb = _bc.subVectors(c, b).length()
  _ac.subVectors(c, a)
  const lat = clamp(_at.subVectors(t, a).length(), Math.abs(lab - lcb) + 1e-3, (lab + lcb) * 0.9995)
  _ax.crossVectors(_ac, pole)
  if (_ax.lengthSq() < 1e-12) _ax.crossVectors(_ac, _cr.set(0, 0, -1))
  if (_ax.lengthSq() < 1e-12) _ax.set(1, 0, 0)
  _ax.normalize()
  _ab.normalize()
  _ac.normalize()
  _ba.copy(_ab).negate()
  _bc.normalize()
  const acab0 = signedAngle(_ac, _ab, _ax)
  const babc0 = signedAngle(_ba, _bc, _ax)
  const acab1 = Math.acos(clamp((lab * lab + lat * lat - lcb * lcb) / (2 * lab * lat), -1, 1))
  const babc1 = Math.acos(clamp((lab * lab + lcb * lcb - lat * lat) / (2 * lab * lcb), -1, 1))
  rotB.setFromAxisAngle(_ax, babc1 - babc0)
  _r0.setFromAxisAngle(_ax, acab1 - acab0)
  _bc.subVectors(c, b).applyQuaternion(rotB)
  _c1.subVectors(b, a).add(_bc).applyQuaternion(_r0).normalize()
  _at.subVectors(t, a).normalize()
  _rw.setFromUnitVectors(_c1, _at)
  rotA.multiplyQuaternions(_rw, _r0)
  return lat
}

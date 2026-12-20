import { Vector3 } from 'three'
import { characterState, type Gender } from '../../../systems/character/characterState'
import type { TransformFxState } from '../../../systems/character/transform'
import { windState } from '../../../systems/wind/windState'
import { FX_KIND } from './characterFxShader'
import type { CharacterFxPool, FxSpawn } from './characterFxPool'

/**
 * CPU side of the character FX: emission rates from the transform state (switch +
 * corruption), spawn points on an approximate body (from characterState pose outputs,
 * with fallbacks while the animator does not publish them). A few dozen spawns per
 * frame at most; everything else runs on the GPU.
 */

// ---- body frame (world) -------------------------------------------------------------
const P = new Vector3()
const C = new Vector3()
const H = new Vector3()
const HR = new Vector3()
const HL = new Vector3()
const FL = new Vector3()
const FR = new Vector3()
const HIPS = new Vector3()
const TIP = new Vector3()
const SHR = new Vector3()
const RIGHT = new Vector3()
const FWD = new Vector3()
const _a = new Vector3()
const _b = new Vector3()
const _p = new Vector3()

function pick(dst: Vector3, src: Vector3, fallback: Vector3): void {
  if (src.lengthSq() > 1e-8 && src.distanceToSquared(P) < 16) dst.copy(src)
  else dst.copy(fallback)
}

function updateBodyFrame(gender: Gender): void {
  const st = characterState
  P.copy(st.position)
  const h = st.heading
  RIGHT.set(Math.cos(h), 0, -Math.sin(h))
  FWD.set(-Math.sin(h), 0, -Math.cos(h))
  const k = gender === 'female' ? 0.93 : 1
  pick(C, st.chest, _a.copy(P).setY(P.y + 1.3 * k))
  pick(H, st.head, _a.copy(P).setY(P.y + 1.64 * k))
  pick(HR, st.handR, _a.copy(P).addScaledVector(RIGHT, 0.36).setY(P.y + 0.84 * k))
  pick(HL, st.handL, _a.copy(P).addScaledVector(RIGHT, -0.36).setY(P.y + 0.84 * k))
  pick(FR, st.rightFoot, _a.copy(P).addScaledVector(RIGHT, 0.11).setY(P.y + 0.05))
  pick(FL, st.leftFoot, _a.copy(P).addScaledVector(RIGHT, -0.11).setY(P.y + 0.05))
  pick(TIP, st.swordTip, _a.copy(HR).addScaledVector(FWD, 0.75).setY(HR.y - 0.25))
  HIPS.copy(C).lerp(_a.copy(FL).add(FR).multiplyScalar(0.5), 0.36)
  SHR.copy(C).addScaledVector(RIGHT, 0.19)
  SHR.y += 0.12
}

// segments of the body volume: [a, b, radius, cumulative weight]
const SEGMENTS: { a: Vector3; b: Vector3; r: number; w: number }[] = [
  { a: H, b: H, r: 0.11, w: 1.0 },
  { a: C, b: H, r: 0.08, w: 0.5 },
  { a: C, b: HIPS, r: 0.17, w: 3.0 },
  { a: SHR, b: HR, r: 0.06, w: 1.1 },
  { a: C, b: HL, r: 0.06, w: 1.1 },
  { a: HIPS, b: FL, r: 0.085, w: 1.8 },
  { a: HIPS, b: FR, r: 0.085, w: 1.8 },
]
const SEG_TOTAL = SEGMENTS.reduce((s, x) => s + x.w, 0)

function randomUnit(pool: CharacterFxPool, out: Vector3): Vector3 {
  const z = pool.rand() * 2 - 1
  const a = pool.rand() * Math.PI * 2
  const r = Math.sqrt(1 - z * z)
  return out.set(r * Math.cos(a), z, r * Math.sin(a))
}

/** random point in the body volume (shell when `shell` ~1) */
function bodyPoint(pool: CharacterFxPool, out: Vector3, shell = 0.85): Vector3 {
  let x = pool.rand() * SEG_TOTAL
  let seg = SEGMENTS[0]
  for (const s of SEGMENTS) {
    seg = s
    x -= s.w
    if (x <= 0) break
  }
  out.copy(seg.a).lerp(seg.b, pool.rand())
  randomUnit(pool, _p)
  return out.addScaledVector(_p, seg.r * (shell + (1 - shell) * pool.rand()))
}

/** body point near height h (m above the feet) */
function bodyPointNear(pool: CharacterFxPool, out: Vector3, h: number): Vector3 {
  const y = P.y + h
  for (let i = 0; i < 6; i++) {
    bodyPoint(pool, out)
    if (Math.abs(out.y - y) < 0.16) return out
  }
  out.y = y + (pool.rand() - 0.5) * 0.2
  return out
}

/** dissolve front height (m) of the material's switch dissolve for a fade value */
export function dissolveFrontHeight(fade: number): number {
  const h01 = 1 - (1.25 * fade - 0.395) / 0.45
  return Math.min(1, Math.max(0, h01)) * 1.85
}

/** a point on the corruption front for uChSpread = s (sword tip -1, hand 0, arm, body) */
function spreadFrontPoint(pool: CharacterFxPool, out: Vector3, s: number): boolean {
  if (s < -1.05) return false
  if (s < 0) {
    out.copy(TIP).lerp(HR, Math.min(1, Math.max(0, s + 1)))
    return true
  }
  if (s < 0.75) {
    out.copy(HR).lerp(SHR, s / 0.75)
    return true
  }
  const d = s - 0.75
  const branch = Math.floor(pool.rand() * 4)
  let len: number
  if (branch === 0) {
    len = C.distanceTo(H) + 0.15
    if (d > len) return false
    out.copy(C).lerp(H, Math.min(1, d / len))
  } else if (branch === 1) {
    len = C.distanceTo(HL)
    if (d > len) return false
    out.copy(C).lerp(HL, d / len)
  } else {
    const foot = branch === 2 ? FL : FR
    const l1 = C.distanceTo(HIPS)
    const l2 = HIPS.distanceTo(foot)
    if (d > l1 + l2) return false
    if (d < l1) out.copy(C).lerp(HIPS, d / l1)
    else out.copy(HIPS).lerp(foot, (d - l1) / l2)
  }
  randomUnit(pool, _p)
  out.addScaledVector(_p, 0.12)
  return true
}

// ---- emission -------------------------------------------------------------------------
const CHANNELS = 16
const acc = new Float32Array(CHANNELS)
const S: FxSpawn = { kind: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, drag: 0, life: 1, size: 0.02, wind: 0, buoy: 0, grow: 0 }

/** how many particles channel `ch` emits this frame for `rate` per second */
function take(ch: number, rate: number, dt: number): number {
  if (rate <= 0) {
    acc[ch] = 0
    return 0
  }
  acc[ch] += rate * dt
  const n = Math.min(48, Math.floor(acc[ch]))
  acc[ch] -= n
  if (acc[ch] > 4) acc[ch] = 4
  return n
}

function set(kind: number, p: Vector3, life: number, size: number): FxSpawn {
  S.kind = kind
  S.x = p.x
  S.y = p.y
  S.z = p.z
  S.vx = S.vy = S.vz = 0
  S.drag = 0
  S.life = life
  S.size = size
  S.wind = 0
  S.buoy = 0
  S.grow = 0
  return S
}

function lerpR(pool: CharacterFxPool, a: number, b: number): number {
  return a + (b - a) * pool.rand()
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

export interface EmitContext {
  pool: CharacterFxPool
  fx: TransformFxState
  /** fx clock (s) */
  time: number
  dt: number
  /** emission scale: quality x reduced effects */
  scale: number
}

export function emitCharacterFx(ctx: EmitContext): void {
  const { pool, fx, time, dt } = ctx
  if (dt <= 0) return
  const R = ctx.scale
  const st = characterState
  updateBodyFrame(st.gender)
  const m = fx.mode
  const g = 1 - m
  const wx = windState.direction.x
  const wz = windState.direction.y

  // ---- character switch -----------------------------------------------------------
  const leaving = fx.leaving
  const arriving = fx.arriving
  const switchEnv = fx.pinnedFade ? 1 : clamp01(1 - fx.switchAge / 2.4) * (fx.switching ? 1 : 0.6)
  if (leaving !== '' || arriving !== '') {
    // small golden particles emerge around the character / dark smoke surrounds it
    for (let n = take(0, 150 * R * g * switchEnv, dt); n > 0; n--) {
      bodyPoint(pool, _b, 1)
      _a.copy(_b).sub(C).setY(0).normalize()
      _b.addScaledVector(_a, lerpR(pool, 0.25, 0.6))
      const s = set(FX_KIND.mote, _b, lerpR(pool, 1.2, 2.2), lerpR(pool, 0.012, 0.026))
      s.vx = _a.x * 0.1
      s.vz = _a.z * 0.1
      s.vy = lerpR(pool, 0.05, 0.3)
      s.drag = 0.6
      s.wind = 0.5
      pool.spawn(time, s)
    }
    for (let n = take(1, 45 * R * m * switchEnv, dt); n > 0; n--) {
      bodyPoint(pool, _b, 1)
      _b.y = P.y + lerpR(pool, 0.05, 1.3)
      _a.copy(_b).sub(C).setY(0).normalize()
      _b.addScaledVector(_a, lerpR(pool, 0.1, 0.45))
      const s = set(FX_KIND.smoke, _b, lerpR(pool, 1.8, 3.0), lerpR(pool, 0.22, 0.4))
      s.vx = _a.x * 0.25
      s.vz = _a.z * 0.25
      s.vy = lerpR(pool, 0.12, 0.35)
      s.drag = 0.5
      s.wind = 0.25
      s.grow = 1.4
      pool.spawn(time, s)
    }
  }
  if (leaving !== '') {
    const f = fx.fade[leaving]
    const act = fx.pinnedFade ? 1 : clamp01((1 - f) * 2.2) * clamp01(f * 6)
    const front = dissolveFrontHeight(f)
    // garden: the body dissolves into luminous petals rising from the dissolve, then the wind
    for (let n = take(2, 300 * R * g * act, dt); n > 0; n--) {
      bodyPointNear(pool, _b, front)
      _a.copy(_b).sub(C).setY(0).normalize()
      const s = set(FX_KIND.petal, _b, lerpR(pool, 2.0, 3.4), lerpR(pool, 0.04, 0.065))
      s.vx = _a.x * lerpR(pool, 0.1, 0.35)
      s.vz = _a.z * lerpR(pool, 0.1, 0.35)
      s.vy = lerpR(pool, 0.35, 0.9)
      s.drag = 0.7
      s.wind = lerpR(pool, 0.8, 1.4)
      s.buoy = 0.05
      pool.spawn(time, s)
    }
    for (let n = take(3, 120 * R * g * act, dt); n > 0; n--) {
      bodyPointNear(pool, _b, front)
      const s = set(FX_KIND.mote, _b, lerpR(pool, 0.8, 1.6), lerpR(pool, 0.01, 0.022))
      s.vy = lerpR(pool, 0.3, 0.8)
      s.drag = 0.8
      s.wind = 1.2
      pool.spawn(time, s)
    }
    // Inverted World: the body dissolves into shadows and crimson sparks
    for (let n = take(4, 230 * R * m * act, dt); n > 0; n--) {
      bodyPointNear(pool, _b, front)
      _a.copy(_b).sub(C).setY(0).normalize()
      const s = set(FX_KIND.shadow, _b, lerpR(pool, 1.0, 2.0), lerpR(pool, 0.025, 0.05))
      s.vx = _a.x * 0.2
      s.vz = _a.z * 0.2
      s.vy = lerpR(pool, 0.3, 0.8)
      s.drag = 0.9
      s.wind = 0.4
      s.grow = 0.8
      pool.spawn(time, s)
    }
    for (let n = take(5, 130 * R * m * act, dt); n > 0; n--) {
      bodyPointNear(pool, _b, front)
      randomUnit(pool, _a)
      const sp = lerpR(pool, 0.8, 2.2)
      const s = set(FX_KIND.spark, _b, lerpR(pool, 0.5, 1.1), lerpR(pool, 0.008, 0.016))
      s.vx = _a.x * sp
      s.vy = Math.abs(_a.y) * sp + 0.6
      s.vz = _a.z * sp
      s.drag = 1.6
      s.buoy = 0.4
      s.wind = 0.3
      pool.spawn(time, s)
    }
  }
  if (arriving !== '') {
    // the new character materialises: light (or shadow) converging onto its body
    const f = fx.fade[arriving]
    const act = clamp01(f * 3) * clamp01((1 - f) * 3) + (fx.switching ? 0.25 : 0)
    for (let n = take(6, 160 * R * act, dt); n > 0; n--) {
      bodyPoint(pool, _b)
      randomUnit(pool, _a)
      const r = lerpR(pool, 0.35, 0.8)
      const life = lerpR(pool, 0.6, 1.0)
      _p.copy(_b).addScaledVector(_a, r)
      const kind = pool.rand() < m ? FX_KIND.shadow : FX_KIND.mote
      const s = set(kind, _p, life, kind === FX_KIND.mote ? lerpR(pool, 0.01, 0.02) : lerpR(pool, 0.02, 0.04))
      s.vx = (-_a.x * r) / life
      s.vy = (-_a.y * r) / life
      s.vz = (-_a.z * r) / life
      pool.spawn(time, s)
    }
  }
  // the soft silhouette between them (both dissolves partial)
  const ov = fx.pinnedFade ? 0.6 : clamp01(Math.min(fx.fade.male, fx.fade.female) * 5)
  for (let n = take(7, 420 * R * ov, dt); n > 0; n--) {
    bodyPoint(pool, _b, 0.92)
    const kind = pool.rand() < m ? FX_KIND.smoke : FX_KIND.mote
    const s = set(kind, _b, lerpR(pool, 0.4, 0.8), kind === FX_KIND.mote ? lerpR(pool, 0.012, 0.024) : lerpR(pool, 0.08, 0.14))
    s.vy = 0.08
    s.wind = 0.6
    pool.spawn(time, s)
  }

  // ---- dimensional transformation ---------------------------------------------------
  const c = fx.corruption
  const forward = fx.trend >= 0
  if (forward) {
    // stage 1: dark particles gather round the character
    for (let n = take(8, 170 * R * c.gather, dt); n > 0; n--) {
      bodyPoint(pool, _b)
      randomUnit(pool, _a)
      _a.y = _a.y * 0.4
      _a.normalize()
      const r = lerpR(pool, 1.0, 2.2)
      const life = lerpR(pool, 1.2, 2.0)
      _p.copy(_b).addScaledVector(_a, r)
      _p.y = Math.max(_p.y, P.y + 0.1)
      const s = set(pool.rand() < 0.8 ? FX_KIND.shadow : FX_KIND.smoke, _p, life, lerpR(pool, 0.025, 0.05))
      if (s.kind === FX_KIND.smoke) {
        s.size = lerpR(pool, 0.12, 0.22)
        s.grow = 0.5
      }
      s.vx = ((_b.x - _p.x) / life) * 1.1
      s.vy = ((_b.y - _p.y) / life) * 1.1
      s.vz = ((_b.z - _p.z) / life) * 1.1
      pool.spawn(time, s)
    }
    // stage 2: crimson sparks and shadow at the spreading front
    for (let n = take(9, 120 * R * c.front, dt); n > 0; n--) {
      if (!spreadFrontPoint(pool, _b, c.spread)) continue
      randomUnit(pool, _a)
      const spark = pool.rand() < 0.55
      const sp = spark ? lerpR(pool, 0.4, 1.4) : lerpR(pool, 0.1, 0.3)
      const s = set(spark ? FX_KIND.spark : FX_KIND.shadow, _b, spark ? lerpR(pool, 0.4, 0.9) : lerpR(pool, 0.8, 1.4), spark ? lerpR(pool, 0.007, 0.014) : lerpR(pool, 0.02, 0.04))
      s.vx = _a.x * sp
      s.vy = _a.y * sp + 0.25
      s.vz = _a.z * sp
      s.drag = 1.4
      s.buoy = spark ? 0.3 : 0.15
      pool.spawn(time, s)
    }
    // stage 4: a wave of dark particles across the ground from the feet + crimson sparks
    for (let n = take(10, 520 * R * c.wave, dt); n > 0; n--) {
      const a = pool.rand() * Math.PI * 2
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      _p.set(P.x + ca * 0.4, P.y, P.z + sa * 0.4)
      const sp = lerpR(pool, 3.5, 6.5)
      const s = set(FX_KIND.ground, _p, lerpR(pool, 1.4, 2.2), lerpR(pool, 0.05, 0.1))
      s.vx = ca * sp
      s.vz = sa * sp
      s.drag = 0.9
      pool.spawn(time, s)
    }
    for (let n = take(11, 160 * R * c.wave, dt); n > 0; n--) {
      bodyPoint(pool, _b)
      randomUnit(pool, _a)
      const sp = lerpR(pool, 1.0, 3.0)
      const s = set(FX_KIND.spark, _b, lerpR(pool, 0.5, 1.2), lerpR(pool, 0.008, 0.016))
      s.vx = _a.x * sp
      s.vy = Math.abs(_a.y) * sp
      s.vz = _a.z * sp
      s.drag = 1.5
      s.buoy = 0.5
      pool.spawn(time, s)
    }
  } else {
    // return: darkness shatters away - dark shards breaking off, dissolving into light
    const ret = Math.max(c.front, c.surge, c.wave * 0.6)
    for (let n = take(12, 230 * R * ret, dt); n > 0; n--) {
      bodyPoint(pool, _b, 1)
      _a.copy(_b).sub(C).normalize()
      const sp = lerpR(pool, 0.4, 1.3)
      const s = set(FX_KIND.shard, _b, lerpR(pool, 1.1, 2.0), lerpR(pool, 0.03, 0.06))
      s.vx = _a.x * sp
      s.vy = _a.y * sp + 0.5
      s.vz = _a.z * sp
      s.drag = 1.1
      s.buoy = -0.4
      s.wind = 0.5
      pool.spawn(time, s)
    }
    for (let n = take(13, 90 * R * ret, dt); n > 0; n--) {
      bodyPoint(pool, _b, 1)
      const s = set(FX_KIND.mote, _b, lerpR(pool, 1.0, 1.8), lerpR(pool, 0.012, 0.022))
      s.vy = lerpR(pool, 0.3, 0.7)
      s.drag = 0.6
      s.wind = 1.0
      pool.spawn(time, s)
    }
  }
  // stage 3+: dark energy surrounding the body (a calm aura once fallen, a surge while it grows)
  const aura = c.energy * (0.25 + 0.75 * c.surge) * (forward ? 1 : 0.5)
  for (let n = take(14, 150 * R * aura, dt); n > 0; n--) {
    bodyPoint(pool, _b, 1)
    _a.copy(_b).sub(C).setY(0).normalize()
    _b.addScaledVector(_a, lerpR(pool, 0.03, 0.15))
    const s = set(FX_KIND.smoke, _b, lerpR(pool, 1.0, 1.8), lerpR(pool, 0.07, 0.14))
    s.vx = _a.x * 0.12 + wx * 0.05
    s.vz = _a.z * 0.12 + wz * 0.05
    s.vy = lerpR(pool, 0.35, 0.8)
    s.drag = 0.4
    s.grow = 1.2
    s.wind = 0.15
    pool.spawn(time, s)
  }
  for (let n = take(15, 22 * R * c.energy * (0.4 + c.surge), dt); n > 0; n--) {
    bodyPoint(pool, _b, 1)
    const s = set(FX_KIND.spark, _b, lerpR(pool, 0.6, 1.2), lerpR(pool, 0.006, 0.012))
    s.vy = lerpR(pool, 0.3, 0.8)
    s.drag = 0.8
    s.buoy = 0.2
    s.wind = 0.3
    pool.spawn(time, s)
  }
}

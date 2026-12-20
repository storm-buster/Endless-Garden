import type { Vector4 } from 'three'

/**
 * Vegetation push field (CPU side of egCharPush in wind.glsl): the body, both feet and a
 * short trail of recent footprints / body positions whose strength decays, so trampled
 * plants straighten up gradually behind the character, plus a ripple that travels
 * outward through the grass while running. Pure (no three.js state): unit-tested.
 */
export const TRAIL_SLOTS = 5
/** time constant (s) of the plants' return once the character has passed */
export const TRAIL_DECAY = 0.9
/** a body sample enters the trail every this many metres travelled */
export const TRAIL_SPACING = 0.42
/** ripple: ring speed (m/s), lifetime (s, one ring at a time while running) */
export const RIPPLE_SPEED = 6
export const RIPPLE_PERIOD = 0.62

export interface PushInput {
  /** the character is placed and drawn (false: everything fades to exactly 0) */
  active: boolean
  x: number
  y: number
  z: number
  groundHeight: number
  speed: number
  grounded: boolean
  leftX: number
  leftY: number
  leftZ: number
  rightX: number
  rightY: number
  rightZ: number
  leftPlanted: boolean
  rightPlanted: boolean
  /** Inverted World blend 0..1 (corrupted plants recoil from farther away) */
  inverted: number
}

interface TrailPoint {
  x: number
  z: number
  r: number
  s: number
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v
}

export function smooth(e0: number, e1: number, x: number): number {
  const t = clamp01((x - e0) / (e1 - e0))
  return t * t * (3 - 2 * t)
}

/** 0 at a stroll, 1 at a run (m/s) */
export function runFactor(speed: number): number {
  return clamp01((speed - 1.8) / 3.2)
}

/** ripple amplitude for a ring of radius r (m) started with amplitude a0 */
export function rippleAmplitude(a0: number, r: number): number {
  return a0 * smooth(0, 0.7, r) * (1 - smooth(1.4, RIPPLE_SPEED * RIPPLE_PERIOD, r))
}

export class PushField {
  /** 0..1 fade of the whole field (hidden character: 0 within ~0.3 s) */
  gate = 0
  readonly trail: TrailPoint[] = Array.from({ length: TRAIL_SLOTS }, () => ({ x: 0, z: 0, r: 0.3, s: 0 }))
  private head = 0
  private lastX = Number.NaN
  private lastZ = Number.NaN
  private travelled = 0
  private ripX = 0
  private ripZ = 0
  private ripR = 99
  private ripA = 0
  private ripTimer = 0

  /** a footprint (step event, landing): pressed plants that recover over TRAIL_DECAY */
  footprint(x: number, z: number, strength: number, radius: number): void {
    const p = this.trail[this.head]
    p.x = x
    p.z = z
    p.r = radius
    p.s = Math.min(1.2, Math.max(0, strength))
    this.head = (this.head + 1) % TRAIL_SLOTS
  }

  reset(): void {
    this.gate = 0
    for (const p of this.trail) p.s = 0
    this.lastX = this.lastZ = Number.NaN
    this.travelled = 0
    this.ripA = 0
    this.ripR = 99
  }

  /**
   * Advances the field and writes the uniforms: `slots` (body, feet, trail), the bound
   * (w = 0 exactly when nothing pushes: the shaders skip the push) and the ripple.
   */
  update(dt: number, i: PushInput, slots: Vector4[], bound: Vector4, ripple: Vector4): void {
    const target = i.active ? 1 : 0
    const step = dt * 3.5
    this.gate = this.gate < target ? Math.min(target, this.gate + step) : Math.max(target, this.gate - step)
    const g = this.gate
    const run = runFactor(i.speed)
    const lift = 1 - smooth(0.06, 0.6, i.y - i.groundHeight)

    // body: bends the plants outward around the legs (corrupted plants recoil from farther)
    const bodyR = (0.48 + 0.2 * run) * (1 + 0.75 * i.inverted)
    slots[0].set(i.x, i.z, bodyR, g * lift * (0.5 + 0.45 * run + 0.25 * i.inverted))
    // feet: pressed down while planted
    this.foot(slots[1], i.leftX, i.leftY, i.leftZ, i.leftPlanted, i, g, run)
    this.foot(slots[2], i.rightX, i.rightY, i.rightZ, i.rightPlanted, i, g, run)

    // trail: a body sample every TRAIL_SPACING metres (on the ground)
    if (i.active && !Number.isNaN(this.lastX)) this.travelled += Math.hypot(i.x - this.lastX, i.z - this.lastZ)
    this.lastX = i.x
    this.lastZ = i.z
    if (this.travelled > TRAIL_SPACING) {
      this.travelled = 0
      if (i.active && lift > 0.5) this.footprint(i.x, i.z, 0.55 + 0.35 * run, 0.38 + 0.12 * run)
    }
    const decay = Math.exp(-dt / TRAIL_DECAY)
    for (let k = 0; k < TRAIL_SLOTS; k++) {
      const p = this.trail[k]
      p.s *= decay
      if (p.s < 0.01) p.s = 0
      slots[3 + k].set(p.x, p.z, p.r, p.s * g)
    }

    // ripple: one ring at a time, restarted under the runner
    this.ripTimer -= dt
    if (run > 0.45 && i.grounded && g > 0.5 && this.ripTimer <= 0) {
      this.ripTimer = RIPPLE_PERIOD
      this.ripX = i.x
      this.ripZ = i.z
      this.ripR = 0.2
      this.ripA = 0.16 + 0.2 * run
    }
    this.ripR += dt * RIPPLE_SPEED
    let ra = rippleAmplitude(this.ripA, this.ripR) * g
    if (ra < 1e-3) ra = 0
    ripple.set(this.ripX, this.ripZ, this.ripR, ra)

    // bound around the body
    let radius = 0
    for (let k = 0; k < slots.length; k++) {
      const s = slots[k]
      if (s.w <= 0) continue
      radius = Math.max(radius, Math.hypot(s.x - i.x, s.y - i.z) + s.z)
    }
    if (ra > 0) radius = Math.max(radius, Math.hypot(this.ripX - i.x, this.ripZ - i.z) + this.ripR + 1.5)
    bound.set(i.x, i.z, radius + 0.05, radius > 0 ? 1 : 0)
  }

  private foot(out: Vector4, x: number, y: number, z: number, planted: boolean, i: PushInput, g: number, run: number): void {
    // ignore unset / implausible feet (animator not running yet)
    const off = Math.hypot(x - i.x, z - i.z)
    if (!(off < 1.4) || g <= 0) {
      out.set(i.x, i.z, 0.3, 0)
      return
    }
    const h = y - i.groundHeight
    const s = g * (planted ? 1 : 0.45) * (1 - smooth(0.12, 0.4, h))
    out.set(x, z, 0.24 + 0.1 * run, s)
  }
}

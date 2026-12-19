import { Vector4 } from 'three'
import type { DayPhases } from '../lighting/environment'
import type { WorldId } from '../world/worldState'
import { mulberry32 } from '../../utils/math'

/**
 * Distant bird flocks (CPU scheduler; the birds themselves are animated on the GPU).
 *
 * Now and then — most often in the morning, never at night — a small flock crosses the
 * sky 180–700 m from the viewer on a gently curving path: either a loose group of small
 * birds with quick wing beats or a ragged V of larger, slower birds. Each flock is one
 * set of uniforms; every bird derives its place in the flock, its wander and its wing
 * beat from its instance seed (see shaders/particles/birdShader.ts).
 */
export const MAX_FLOCKS = 3
export const BIRDS_PER_FLOCK = 14

export const FLOCK_LOOSE = 0
export const FLOCK_V = 1

export interface FlockUniforms {
  /** (start x, start z, start time s, duration s) */
  a: Vector4[]
  /** (velocity x, velocity z, altitude (world y), bird count) */
  b: Vector4[]
  /** (type, seed, spacing m, wingspan m) */
  c: Vector4[]
}

export function createFlockUniforms(): FlockUniforms {
  const make = () => Array.from({ length: MAX_FLOCKS }, () => new Vector4(0, 0, -1e6, 1))
  return { a: make(), b: make(), c: make() }
}

/** Relative flock frequency for the time of day (0 at night). */
export function flockRate(p: DayPhases): number {
  return p.dawn * 0.55 + p.morning * 1 + p.afternoon * 0.4 + p.golden * 0.7 + p.sunset * 0.3
}

/**
 * Birds and the Inverted World. Stage 1 of a transition away from the garden (hush)
 * frightens every flock: the birds burst apart, flee and fade within the hush. None fly
 * in the Inverted World. On the way back they return only once the garden is restored
 * (the settle stage), as new flocks arriving from afar.
 */
export interface BirdWorldPresence {
  /** 0..1 — scheduling gate (1 = the garden exactly as before) */
  life: number
  /** 0..1 — visibility multiplier of the flocks in the sky */
  visibility: number
  /** 0..1 — how far the flocks have burst apart (only while the garden is being left) */
  scatter: number
}

export interface BirdWorldInput {
  from: WorldId
  blend: number
  hush: number
}

export function birdWorldPresence(w: BirdWorldInput, out: BirdWorldPresence): BirdWorldPresence {
  const life = Math.min(1, Math.max(0, (1 - w.blend) * (1 - w.hush)))
  out.life = life
  if (w.from === 'garden') {
    // leaving (or rewinding back into) the garden: the scatter plays forwards / backwards
    out.scatter = 1 - life
    out.visibility = 1 - out.scatter * out.scatter
  } else {
    // returning: no flock is left in the sky, new ones fade in from afar
    out.scatter = 0
    out.visibility = life
  }
  return out
}

export interface FlockView {
  x: number
  z: number
  /** radians; 0 looks toward −Z, positive turns toward −X */
  yaw: number
}

export class BirdFlocks {
  readonly uniforms: FlockUniforms
  private readonly rand: () => number
  private nextAt = 0
  private primed = false
  /** flocks currently in the sky */
  active = 0

  /** terrain height under a point (flocks keep a constant absolute altitude) */
  private readonly ground: (x: number, z: number) => number

  constructor(ground: (x: number, z: number) => number = () => 0, uniforms: FlockUniforms = createFlockUniforms(), seed = 77) {
    this.ground = ground
    this.uniforms = uniforms
    this.rand = mulberry32(seed)
  }

  /** Removes every flock from the sky (they have fled into the Inverted World). */
  clear(): void {
    for (let i = 0; i < MAX_FLOCKS; i++) this.uniforms.a[i].z = -1e6
    this.active = 0
  }

  /** Brings the next flock forward to at most `delay` seconds from `time`. */
  resume(time: number, delay: number): void {
    this.nextAt = Math.min(this.nextAt, time + delay)
  }

  private freeSlot(time: number): number {
    const a = this.uniforms.a
    for (let i = 0; i < MAX_FLOCKS; i++) if (time > a[i].z + a[i].w) return i
    return -1
  }

  /**
   * Spawns a flock whose path passes 180–`maxDistance` m from the viewer, crossing the
   * view at a bearing within ±`spread`/2 of the view direction. `progress` (0..1) starts
   * it mid-flight.
   */
  spawn(time: number, view: FlockView, progress = 0, spread = 2.1, maxDistance = 700): boolean {
    const slot = this.freeSlot(time)
    if (slot < 0) return false
    const r = this.rand
    const type = r() < 0.38 ? FLOCK_V : FLOCK_LOOSE
    const distance = 180 + Math.pow(r(), 0.8) * (maxDistance - 180)
    // bearing of the closest approach: mostly within the view (±60° by default)
    const bearing = view.yaw + (r() - 0.5) * spread
    const lookX = -Math.sin(bearing)
    const lookZ = -Math.cos(bearing)
    const px = view.x + lookX * distance
    const pz = view.z + lookZ * distance
    // flight direction: across the line of sight (±35°), either way
    const side = r() < 0.5 ? 1 : -1
    const heading = bearing + side * (Math.PI / 2 + (r() - 0.5) * 1.2)
    const speed = type === FLOCK_V ? 11 + r() * 5 : 8 + r() * 5
    const vx = -Math.sin(heading) * speed
    const vz = -Math.cos(heading) * speed
    const length = 650 + r() * 450
    const duration = length / speed
    const start = time - progress * duration
    this.uniforms.a[slot].set(px - (vx * duration) / 2, pz - (vz * duration) / 2, start, duration)
    const count = type === FLOCK_V ? 5 + Math.floor(r() * 8) : 4 + Math.floor(r() * 11)
    // constant absolute altitude: 40–110 m above the ground at the closest approach
    this.uniforms.b[slot].set(vx, vz, this.ground(px, pz) + 40 + r() * 70, Math.min(BIRDS_PER_FLOCK, count))
    const spacing = type === FLOCK_V ? 3 + r() * 1.5 : 2.2 + r() * 2.5
    const span = type === FLOCK_V ? 1.5 + r() * 0.4 : 0.6 + r() * 0.3
    this.uniforms.c[slot].set(type, r() * 100, spacing, span)
    return true
  }

  /** Call every frame. `rate` = flockRate(phases) × enabled; `time` = uTime. */
  update(time: number, rate: number, view: FlockView): void {
    if (!this.primed) {
      this.primed = true
      // by day, the first flock is already crossing the view when the garden opens
      if (rate > 0.2) this.spawn(time, view, 0.4 + this.rand() * 0.12, 0.6, 420)
      this.nextAt = time + this.interval(rate)
    }
    if (rate > 0.02 && time >= this.nextAt) {
      this.spawn(time, view)
      this.nextAt = time + this.interval(rate)
    } else if (rate <= 0.02) {
      // nothing scheduled at night; resume promptly at dawn
      this.nextAt = Math.min(this.nextAt, time + 20)
    }
    let n = 0
    for (let i = 0; i < MAX_FLOCKS; i++) {
      const a = this.uniforms.a[i]
      if (time >= a.z && time <= a.z + a.w) n++
    }
    this.active = n
  }

  private interval(rate: number): number {
    // ~40 s between flocks on a bright morning, rarer otherwise
    return (28 + this.rand() * 40) / Math.max(0.15, rate)
  }
}

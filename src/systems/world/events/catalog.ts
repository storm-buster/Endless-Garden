import { smoothstep } from '../../../utils/math'
import { createSample, ffCluster } from '../../effects/fireflyModel'
import { ahr, angleDiff, azimuthOf, DEG, lerp, moonAzimuth, moonInView, setV4, viewAzimuth, wrapAngle } from './geometry'
import type { EventContext, EventName, EventOutputs } from './types'

/**
 * The catalogue of Inverted World events. Each event is one object holding the state of
 * its single possible instance (an event never runs twice at once), so nothing is
 * allocated while they run. Every value an event writes is an envelope that starts and
 * ends at exactly 0 and is continuous in between; `fade` (1 → 0 when the world is left)
 * scales every amount.
 *
 * Contract of tick(): called once per frame while running (after `t += dt`). It returns
 * false — writing nothing — once the event is over, so its channels fall back to their
 * garden defaults that very frame.
 */
export type Rng = () => number

export abstract class WorldEvent {
  abstract readonly name: EventName
  /** relative selection weight (0 = scheduled separately) */
  abstract readonly weight: number
  /** seconds after its end before it may be chosen again */
  abstract readonly cooldown: number
  running = false
  /** seconds since start */
  t = 0
  /** while true the event occupies the main slot (no regular event may start) */
  blocking = true
  /** scheduler time from which it may run again */
  readyAt = 0
  /** cheap condition, evaluated only when the scheduler is choosing */
  canStart(_ctx: EventContext): boolean {
    return true
  }
  start(ctx: EventContext, rng: Rng): void {
    this.running = true
    this.t = 0
    this.blocking = true
    this.begin(ctx, rng)
  }
  protected abstract begin(ctx: EventContext, rng: Rng): void
  abstract tick(ctx: EventContext, dt: number, out: EventOutputs, fade: number): boolean
  /** debug: event-specific phase label */
  phase(): string {
    return 'run'
  }
}

/** point at distance d along azimuth az from the camera */
function aheadX(ctx: EventContext, az: number, d: number): number {
  return ctx.camX + Math.sin(az) * d
}
function aheadZ(ctx: EventContext, az: number, d: number): number {
  return ctx.camZ - Math.cos(az) * d
}

// ---------------------------------------------------------------- still
/** Distant flowers suddenly motionless: a patch 40–120 m ahead stops dead, then slowly breathes again. */
export class StillEvent extends WorldEvent {
  readonly name = 'still'
  readonly weight = 1
  readonly cooldown = 150
  static readonly ATTACK = 0.7
  static readonly RELEASE = 4.5
  private cx = 0
  private cz = 0
  private r = 1
  private hold = 0
  protected begin(ctx: EventContext, rng: Rng): void {
    const az = viewAzimuth(ctx.yaw) + (rng() - 0.5) * 40 * DEG
    const d = lerp(40, 120, rng())
    this.cx = aheadX(ctx, az, d)
    this.cz = aheadZ(ctx, az, d)
    this.r = lerp(15, 35, rng())
    this.hold = lerp(5, 10, rng())
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    const A = StillEvent.ATTACK
    const R = StillEvent.RELEASE
    if (this.t >= A + this.hold + R) return false
    setV4(out.still, this.cx, this.cz, this.r, ahr(this.t, A, this.hold, R) * fade)
    return true
  }
}

// ---------------------------------------------------------------- fronts (ghost wave, gust)
abstract class FrontEvent extends WorldEvent {
  protected abstract readonly amplitude: number
  /** half-spread (deg) around the upwind direction */
  protected abstract readonly spread: number
  protected abstract readonly dist: readonly [number, number]
  protected abstract readonly speed: number
  private ox = 0
  private oz = 0
  private d = 0
  private v = 0
  protected begin(ctx: EventContext, rng: Rng): void {
    const upwind = azimuthOf(-ctx.windX, -ctx.windZ)
    const az = upwind + (rng() * 2 - 1) * this.spread * DEG
    this.d = lerp(this.dist[0], this.dist[1], rng())
    this.v = this.speed * lerp(0.9, 1.1, rng())
    this.ox = aheadX(ctx, az, this.d)
    this.oz = aheadZ(ctx, az, this.d)
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    const radius = this.t * this.v
    const end = this.d + 130 // well past the player
    if (radius >= end) return false
    const env = smoothstep(0, 2.5, this.t) * (1 - smoothstep(this.d + 40, end, radius))
    setV4(out.front, this.ox, this.oz, radius, this.amplitude * env * fade)
    return true
  }
}

/** A wave rolls through the vegetation without any wind (negative amplitude). */
export class GhostWaveEvent extends FrontEvent {
  readonly name = 'ghostwave'
  readonly weight = 0.8
  readonly cooldown = 240
  protected readonly amplitude = -0.8
  protected readonly spread = 100
  protected readonly dist = [250, 400] as const
  protected readonly speed = 14
}

/** The massive travelling gust, seen approaching from far upwind. */
export class GustEvent extends FrontEvent {
  readonly name = 'gust'
  readonly weight = 0.8
  readonly cooldown = 240
  protected readonly amplitude = 1
  protected readonly spread = 25
  protected readonly dist = [300, 500] as const
  protected readonly speed = 16
}

// ---------------------------------------------------------------- shadow
/** A vast shadow slides across the view, 60–150 m away, at 15–25 m/s. */
export class ShadowEvent extends WorldEvent {
  readonly name = 'shadow'
  readonly weight = 0.8
  readonly cooldown = 240
  private ax = 0
  private az = 0
  private vx = 0
  private vz = 0
  private r = 1
  private dur = 1
  private dark = 0.5
  protected begin(ctx: EventContext, rng: Rng): void {
    const view = viewAzimuth(ctx.yaw) + (rng() - 0.5) * 30 * DEG
    const R = lerp(40, 90, rng())
    const D = Math.max(lerp(60, 150, rng()), R * 0.9 + 25)
    const speed = lerp(15, 25, rng())
    const side = rng() < 0.5 ? -1 : 1
    const fx = Math.sin(view)
    const fz = -Math.cos(view)
    // the view's right-hand side (azimuth + 90°), flipped for right → left crossings
    const rx = Math.cos(view) * side
    const rz = Math.sin(view) * side
    // start and end beyond the edges of the view (horizontal half-FOV ≈ 46°)
    const L = D * 1.15 + R
    this.ax = ctx.camX + fx * D - rx * L
    this.az = ctx.camZ + fz * D - rz * L
    this.vx = rx * speed
    this.vz = rz * speed
    this.r = R
    this.dur = (2 * L) / speed
    this.dark = ctx.reducedEffects ? 0.42 : 0.5
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    const t = this.t
    if (t >= this.dur) return false
    const env = smoothstep(0, 2.5, t) * (1 - smoothstep(this.dur - 2.5, this.dur, t))
    setV4(out.shadow, this.ax + this.vx * t, this.az + this.vz * t, this.r, this.dark * env * fade)
    return true
  }
}

// ---------------------------------------------------------------- silence
/** Every ambient sound fades into near silence (attack 1.5 s, hold 3–5 s, release 2 s). */
export class SilenceEvent extends WorldEvent {
  readonly name = 'silence'
  readonly weight = 0.7
  readonly cooldown = 200
  private hold = 3
  protected begin(_ctx: EventContext, rng: Rng): void {
    this.hold = lerp(3, 5, rng())
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    if (this.t >= 1.5 + this.hold + 2) return false
    out.silence = Math.max(out.silence, ahr(this.t, 1.5, this.hold, 2) * fade)
    return true
  }
}

// ---------------------------------------------------------------- vanish
const _ff = createSample()

/**
 * Finds a firefly group near the player's path (15–25 m ahead, ±12°) from the
 * world-anchored cluster field (the same field the fireflies use). Writes the best point
 * into `res` and returns its cluster-core strength (0 = nothing there).
 */
export function findFireflyGroup(ctx: EventContext, res: { x: number; z: number }): number {
  const view = viewAzimuth(ctx.yaw)
  // fallback (forced from the debug bridge with no group around): 20 m straight ahead
  res.x = aheadX(ctx, view, 20)
  res.z = aheadZ(ctx, view, 20)
  let best = 0
  for (let i = 0; i < 4; i++) {
    const d = 15 + i * 3.3
    for (let j = -1; j <= 1; j++) {
      const az = view + j * 12 * DEG
      const x = aheadX(ctx, az, d)
      const z = aheadZ(ctx, az, d)
      ffCluster(x, z, 0, _ff)
      if (_ff.core > best) {
        best = _ff.core
        res.x = x
        res.z = z
      }
    }
  }
  return best
}

/** A cluster of lights goes out when the player approaches it (or after 20 s). */
export class VanishEvent extends WorldEvent {
  readonly name = 'vanish'
  readonly weight = 0.9
  readonly cooldown = 180
  static readonly MIN_CORE = 0.35
  private readonly at = { x: 0, z: 0 }
  private r = 7
  private stage = 0
  private tp = 0
  canStart(ctx: EventContext): boolean {
    return ctx.fireflyActivity > 0.25 && findFireflyGroup(ctx, this.at) >= VanishEvent.MIN_CORE
  }
  protected begin(ctx: EventContext, rng: Rng): void {
    findFireflyGroup(ctx, this.at)
    this.r = lerp(6, 9, rng())
    this.stage = 0
    this.tp = 0
  }
  tick(ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    const t = this.t
    const d = Math.hypot(ctx.camX - this.at.x, ctx.camZ - this.at.z)
    let v = 0
    if (this.stage === 0) {
      if (d < 8 || t > 20) {
        this.stage = 1
        this.tp = t
      }
    }
    if (this.stage === 1) {
      const s = t - this.tp
      v = smoothstep(0, 1, s)
      if ((s > 6 && d > 28) || s > 14) {
        this.stage = 2
        this.tp = t
      }
    }
    if (this.stage === 2) {
      const s = t - this.tp
      if (s >= 5) return false
      v = 1 - smoothstep(0, 5, s)
    }
    setV4(out.fliesAt, this.at.x, this.at.z, this.r, 0)
    out.flies.y = Math.max(out.flies.y, v * fade)
    return true
  }
  phase(): string {
    return this.stage === 0 ? 'waiting' : this.stage === 1 ? 'vanished' : 'returning'
  }
}

// ---------------------------------------------------------------- gaze
/** Flowers behind the player slowly turn toward them; released when the player looks back. */
export class GazeEvent extends WorldEvent {
  readonly name = 'gaze'
  readonly weight = 0.9
  readonly cooldown = 200
  static readonly RAMP = 6
  static readonly RELEASE = 6
  private az0 = 0
  private hold = 10
  private rel = -1
  private relFrom = 0
  canStart(ctx: EventContext): boolean {
    return ctx.speed < 2.4
  }
  protected begin(ctx: EventContext, rng: Rng): void {
    this.az0 = viewAzimuth(ctx.yaw)
    this.hold = lerp(8, 18, rng())
    this.rel = -1
    this.relFrom = 0
  }
  tick(ctx: EventContext, dt: number, out: EventOutputs, fade: number): boolean {
    let level: number
    if (this.rel < 0) {
      level = smoothstep(0, GazeEvent.RAMP, this.t)
      const observed = angleDiff(viewAzimuth(ctx.yaw), this.az0) > 100 * DEG || ctx.speed > 4
      if (this.t >= GazeEvent.RAMP + this.hold || (observed && this.t > 0.5)) {
        this.rel = 0
        this.relFrom = level
      }
    } else {
      this.rel += dt
      if (this.rel >= GazeEvent.RELEASE) return false
      level = this.relFrom * (1 - smoothstep(0, GazeEvent.RELEASE, this.rel))
    }
    out.gaze.x = Math.max(out.gaze.x, level * fade)
    return true
  }
  phase(): string {
    return this.rel < 0 ? 'turning' : 'releasing'
  }
}

// ---------------------------------------------------------------- fog
/** A distant patch of fog (80–200 m) drifting against the wind. */
export class FogEvent extends WorldEvent {
  readonly name = 'fog'
  readonly weight = 1
  readonly cooldown = 150
  private cx = 0
  private cz = 0
  private vx = 0
  private vz = 0
  private r = 30
  private life = 40
  protected begin(ctx: EventContext, rng: Rng): void {
    const az = viewAzimuth(ctx.yaw) + (rng() - 0.5) * 80 * DEG
    const d = lerp(80, 200, rng())
    this.cx = aheadX(ctx, az, d)
    this.cz = aheadZ(ctx, az, d)
    this.r = lerp(25, 50, rng())
    const speed = lerp(1.8, 3.4, rng())
    this.vx = -ctx.windX * speed
    this.vz = -ctx.windZ * speed
    this.life = lerp(32, 50, rng())
  }
  tick(_ctx: EventContext, dt: number, out: EventOutputs, fade: number): boolean {
    if (this.t >= this.life) return false
    this.cx += this.vx * dt
    this.cz += this.vz * dt
    setV4(out.fog, this.cx, this.cz, this.r, 0.6 * ahr(this.t, 6, this.life - 13, 7) * fade)
    return true
  }
}

// ---------------------------------------------------------------- note
/** A faint musical note far away (mostly behind or beside the player). */
export class NoteEvent extends WorldEvent {
  readonly name = 'note'
  readonly weight = 1.1
  readonly cooldown = 100
  static readonly DURATION = 7
  private az = 0
  private d = 100
  private fired = false
  protected begin(ctx: EventContext, rng: Rng): void {
    this.az = wrapAngle(viewAzimuth(ctx.yaw) + Math.PI + (rng() - 0.5) * 200 * DEG)
    this.d = lerp(60, 200, rng())
    this.fired = false
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    if (this.t >= NoteEvent.DURATION) return false
    if (!this.fired && fade >= 1) {
      this.fired = true
      out.noteAzimuth = this.az
      out.noteDistance = this.d
      out.noteSeq++
    }
    return true
  }
}

// ---------------------------------------------------------------- silhouette
/** A large shape suggested within distant clouds, away from the moon (2–4 s). */
export class SilhouetteEvent extends WorldEvent {
  readonly name = 'silhouette'
  readonly weight = 0.6
  readonly cooldown = 300
  private az = 0
  private hold = 1
  canStart(ctx: EventContext): boolean {
    return ctx.pitch > -0.35 && angleDiff(viewAzimuth(ctx.yaw), moonAzimuth(ctx)) > 70 * DEG
  }
  protected begin(ctx: EventContext, rng: Rng): void {
    const moon = moonAzimuth(ctx)
    let az = viewAzimuth(ctx.yaw) + (rng() - 0.5) * 50 * DEG
    const off = wrapAngle(az - moon)
    if (Math.abs(off) < 60 * DEG) az = moon + (off < 0 ? -60 : 60) * DEG
    this.az = wrapAngle(az)
    this.hold = lerp(0.4, 1.6, rng())
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    if (this.t >= 0.8 + this.hold + 1.2) return false
    out.sky.x = Math.max(out.sky.x, ahr(this.t, 0.8, this.hold, 1.2) * fade)
    out.sky.y = this.az
    return true
  }
}

// ---------------------------------------------------------------- moon
/**
 * The moon changes subtly while nobody looks: uInvSky.z only moves while the moon is out
 * of view, holds 25–50 s, and only changes back while unobserved too. Once changed it
 * leaves the main slot (other events may run while it waits).
 */
export class MoonEvent extends WorldEvent {
  readonly name = 'moon'
  readonly weight = 0.6
  readonly cooldown = 300
  static readonly SWITCH = 1.6
  private p = 0
  private stage = 0
  private th = 0
  private hold = 30
  canStart(ctx: EventContext): boolean {
    return ctx.moonVis > 0.5 && !moonInView(ctx)
  }
  protected begin(_ctx: EventContext, rng: Rng): void {
    this.p = 0
    this.stage = 0
    this.th = 0
    this.hold = lerp(25, 50, rng())
  }
  tick(ctx: EventContext, dt: number, out: EventOutputs, fade: number): boolean {
    const unobserved = !moonInView(ctx)
    if (this.stage === 0) {
      if (unobserved) this.p = Math.min(1, this.p + dt / MoonEvent.SWITCH)
      if (this.p >= 1) {
        this.stage = 1
        this.blocking = false
      }
    } else if (this.stage === 1) {
      this.th += dt
      if (this.th >= this.hold) this.stage = 2
    } else {
      if (unobserved) this.p = Math.max(0, this.p - dt / MoonEvent.SWITCH)
      if (this.p <= 0) return false
    }
    out.sky.z = Math.max(out.sky.z, smoothstep(0, 1, this.p) * fade)
    return true
  }
  phase(): string {
    return this.stage === 0 ? 'changing' : this.stage === 1 ? 'changed' : 'restoring'
  }
}

// ---------------------------------------------------------------- fireflies
/** Every firefly freezes mid-air (3–5 s). */
export class FreezeEvent extends WorldEvent {
  readonly name = 'freeze'
  readonly weight = 0.8
  readonly cooldown = 180
  private hold = 2
  canStart(ctx: EventContext): boolean {
    return ctx.fireflyActivity > 0.25
  }
  protected begin(_ctx: EventContext, rng: Rng): void {
    this.hold = lerp(1.6, 3.4, rng())
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    if (this.t >= 0.6 + this.hold + 1.2) return false
    out.flies.x = Math.max(out.flies.x, ahr(this.t, 0.6, this.hold, 1.2) * fade)
    return true
  }
}

/** Fireflies gather round the viewer (10–20 s). */
export class GatherEvent extends WorldEvent {
  readonly name = 'gather'
  readonly weight = 0.7
  readonly cooldown = 240
  private hold = 5
  canStart(ctx: EventContext): boolean {
    return ctx.fireflyActivity > 0.25
  }
  protected begin(_ctx: EventContext, rng: Rng): void {
    this.hold = lerp(2, 12, rng())
  }
  tick(_ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    if (this.t >= 4 + this.hold + 4) return false
    out.flies.z = Math.max(out.flies.z, ahr(this.t, 4, this.hold, 4) * fade)
    return true
  }
}

// ---------------------------------------------------------------- the crimson pulse
/**
 * THE CRIMSON PULSE (22 s):
 *   0 → 4 s    the moon slowly brightens (uInvGaze.w), the score sinks into a drone (cues.pulse)
 *   3 → 5.5 s  the wind stops (uInvGaze.z), the fireflies freeze (uInvFlies.x, 3.8 → 4.6 s)
 *   4 → 10 s   a crimson ring sweeps out from the player (uInvPulse: radius 0 → 700 m,
 *              intensity 1 fading with the radius); flowers turn to the moon (uInvGaze.y)
 *   10 → 16 s  everything stays eerily still
 *   16 → 22 s  everything returns (all back to 0)
 * uInvPulse keeps origin + radius 700 (intensity 0) until the end, so consumers can use
 * "inside the ring" as a mask for the whole event.
 */
export class PulseEvent extends WorldEvent {
  readonly name = 'pulse'
  readonly weight = 0
  readonly cooldown = 0
  static readonly DURATION = 22
  static readonly RING_START = 4
  static readonly RING_TIME = 6
  static readonly RING_REACH = 700
  private ox = 0
  private oz = 0
  private launched = false
  private ring = 1
  protected begin(ctx: EventContext, _rng: Rng): void {
    this.launched = false
    this.ring = ctx.reducedEffects ? 0.7 : 1
  }
  tick(ctx: EventContext, _dt: number, out: EventOutputs, fade: number): boolean {
    const t = this.t
    if (t >= PulseEvent.DURATION) return false
    const back = 1 - smoothstep(16, 22, t)
    const g = out.gaze
    g.y = Math.max(g.y, smoothstep(4.5, 10.5, t) * back * fade)
    g.z = Math.max(g.z, smoothstep(3, 5.5, t) * back * fade)
    g.w = Math.max(g.w, smoothstep(0, 4, t) * back * fade)
    out.flies.x = Math.max(out.flies.x, smoothstep(3.8, 4.6, t) * (1 - smoothstep(16, 21, t)) * fade)
    out.drone = Math.max(out.drone, smoothstep(1, 5, t) * back * fade)
    if (!this.launched && t >= PulseEvent.RING_START) {
      this.launched = true
      this.ox = ctx.camX
      this.oz = ctx.camZ
    }
    if (this.launched) {
      const k = Math.min(1, Math.max(0, (t - PulseEvent.RING_START) / PulseEvent.RING_TIME))
      const radius = PulseEvent.RING_REACH * Math.pow(k, 1.3)
      const w = smoothstep(4, 4.6, t) * Math.pow(1 - k, 1.2) * this.ring
      setV4(out.pulse, this.ox, this.oz, radius, w * fade)
    }
    return true
  }
  phase(): string {
    const t = this.t
    return t < 4 ? 'brightening' : t < 10 ? 'sweeping' : t < 16 ? 'still' : 'returning'
  }
}

export function createEventCatalog(): WorldEvent[] {
  return [
    new StillEvent(),
    new GhostWaveEvent(),
    new GustEvent(),
    new ShadowEvent(),
    new SilenceEvent(),
    new VanishEvent(),
    new GazeEvent(),
    new FogEvent(),
    new NoteEvent(),
    new SilhouetteEvent(),
    new MoonEvent(),
    new FreezeEvent(),
    new GatherEvent(),
    new PulseEvent(),
  ]
}

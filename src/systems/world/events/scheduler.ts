import { mulberry32, smoothstep } from '../../../utils/math'
import { createEventCatalog, type Rng, type WorldEvent } from './catalog'
import { lerp } from './geometry'
import { createEventOutputs, resetEventOutputs, type EventContext, type EventName, type EventOutputs } from './types'
import type { WorldState } from '../worldState'

/**
 * EnvironmentalEventManager — the psychological atmosphere of the Inverted World.
 *
 * A seeded, frame-driven scheduler (the clock is the sum of the `dt` passed to step(), so
 * tests inject both the clock and the RNG). It only runs in the settled Inverted World:
 *
 *  - the first event 40–90 s after arriving, then one every ~45–150 s (start to start,
 *    and never sooner than 15 s after the previous one freed the main slot);
 *  - weighted random choice among the events whose cool-down has expired and whose
 *    condition holds; never the same event twice in a row; one event at a time (the
 *    moon change leaves the main slot once the moon has changed);
 *  - THE CRIMSON PULSE every 4–9 minutes (the first one 2.5–7 minutes after arriving,
 *    never in the first 90 s), keeping the same global gap;
 *  - leaving the world fades every running event out in 1.2 s, then every channel is
 *    reset to its exact garden default. Nothing is ever scheduled in the garden.
 */
export const SCHEDULE = {
  firstGap: [40, 90],
  gap: [45, 150],
  /** minimum quiet time after the main slot is freed */
  quietAfter: 15,
  /** retry delay when no event is eligible */
  retry: 4,
  pulseFirst: [150, 420],
  pulseGap: [240, 540],
  /** regular events hold back when the pulse is due within this many seconds */
  pulseQuietBefore: 30,
  /** the pulse waits this long after the main slot was freed */
  pulseQuietAfter: 10,
  /** fade-out of every running event when the world is left (≤ 1.5 s) */
  exitFade: 1.2,
} as const

export type EventListener = (name: EventName, kind: 'start' | 'end', now: number) => void

/** Events only run in the settled Inverted World (no transition, blend > 0.98). */
export function eventsActive(w: Pick<WorldState, 'blend' | 'transitioning' | 'target'>): boolean {
  return w.blend > 0.98 && !w.transitioning && w.target === 'inverted'
}

export interface SchedulerOptions {
  seed?: number
  rng?: Rng
  listener?: EventListener
}

export interface EventSchedulerState {
  now: number
  active: boolean
  draining: boolean
  /** seconds until the next regular event may start (Infinity when not in the Inverted World) */
  nextIn: number
  pulseIn: number
  last: EventName | null
  forced: EventName | null
  running: { name: EventName; t: number; phase: string; blocking: boolean }[]
  cooldowns: Partial<Record<EventName, number>>
  history: { name: EventName; at: number }[]
  outputs: Record<string, number[] | number>
}

const HISTORY = 24

export class EventScheduler {
  readonly out: EventOutputs = createEventOutputs()
  readonly events: readonly WorldEvent[]
  private readonly byName = {} as Record<EventName, WorldEvent>
  private readonly regular: WorldEvent[]
  private readonly eligible: Uint8Array
  private readonly pulse: WorldEvent
  private readonly rng: Rng
  private readonly listener?: EventListener

  /** scheduler clock (s) */
  now = 0
  /** in the settled Inverted World (events may be scheduled) */
  arrived = false
  arrivedAt = 0
  /** seconds since the world was left (fading out), -1 = not draining */
  exitT = -1
  nextAt = Infinity
  pulseAt = Infinity
  lastName: EventName | null = null
  private lastStartAt = -Infinity
  private lastFreeAt = -Infinity
  private gapDrawn: number = SCHEDULE.gap[0]
  private slotBusy = false
  private forced: EventName | null = null
  private forcedNotBefore = 0
  private forcedDelay = 0
  /** true while nothing runs and every output is at its default */
  idle = true

  private readonly histName: (EventName | null)[] = new Array(HISTORY).fill(null)
  private readonly histAt = new Float64Array(HISTORY)
  private histHead = 0

  constructor(opts: SchedulerOptions = {}) {
    this.rng = opts.rng ?? mulberry32(opts.seed ?? 20251219)
    this.listener = opts.listener
    this.events = createEventCatalog()
    for (const ev of this.events) this.byName[ev.name] = ev
    this.pulse = this.byName.pulse
    this.regular = this.events.filter((e) => e !== this.pulse)
    this.eligible = new Uint8Array(this.regular.length)
  }

  get(name: EventName): WorldEvent {
    return this.byName[name]
  }

  /** Advances the scheduler by dt seconds and recomputes `out`. */
  step(ctx: EventContext, dt: number): void {
    const d = Math.min(Math.max(Number.isFinite(dt) ? dt : 0, 0), 0.1)
    this.now += d
    const out = this.out
    resetEventOutputs(out)

    if (ctx.active && this.exitT < 0) {
      if (!this.arrived) this.arrive()
    } else if (this.arrived || this.exitT >= 0) {
      // the world was left: fade out (a queued forced event survives until the next arrival)
      if (this.exitT < 0) {
        this.exitT = 0
        this.arrived = false
      } else this.exitT += d
    }
    const fade = this.exitT < 0 ? 1 : 1 - smoothstep(0, SCHEDULE.exitFade, this.exitT)

    let running = 0
    const evs = this.events
    for (let i = 0; i < evs.length; i++) {
      const ev = evs[i]
      if (!ev.running) continue
      ev.t += d
      if (ev.tick(ctx, d, out, fade)) running++
      else this.finish(ev)
    }
    if (this.exitT >= SCHEDULE.exitFade) {
      for (let i = 0; i < evs.length; i++) if (evs[i].running) this.finish(evs[i])
      resetEventOutputs(out)
      running = 0
      this.exitT = -1
      this.slotBusy = false
    }
    if (this.arrived) running += this.schedule(ctx)
    this.idle = running === 0
  }

  /**
   * Debug: queue `name`; it starts as soon as the settled Inverted World has lasted
   * `delay` seconds and `delay` seconds have passed (ignoring cool-downs, gaps and
   * conditions). Returns false for an unknown name.
   */
  force(name: EventName, delay = 0): boolean {
    if (!(name in this.byName)) return false
    this.forced = name
    this.forcedDelay = delay
    this.forcedNotBefore = this.now + delay
    return true
  }

  /** Debug: start `name` at the next step (queued until the Inverted World has settled). */
  trigger(name: EventName): boolean {
    return this.force(name, 0)
  }

  /** Debug snapshot (allocates: never call per frame). */
  state(): EventSchedulerState {
    const o = this.out
    const v = (c: { x: number; y: number; z: number; w: number }) => [c.x, c.y, c.z, c.w]
    const cooldowns: Partial<Record<EventName, number>> = {}
    for (const ev of this.events) if (ev.readyAt > this.now) cooldowns[ev.name] = Math.round((ev.readyAt - this.now) * 10) / 10
    const history: { name: EventName; at: number }[] = []
    for (let i = 0; i < HISTORY; i++) {
      const k = (this.histHead - 1 - i + HISTORY) % HISTORY
      const n = this.histName[k]
      if (n) history.push({ name: n, at: Math.round(this.histAt[k] * 10) / 10 })
    }
    return {
      now: this.now,
      active: this.arrived,
      draining: this.exitT >= 0,
      nextIn: this.arrived ? this.nextAt - this.now : Infinity,
      pulseIn: this.arrived ? this.pulseAt - this.now : Infinity,
      last: this.lastName,
      forced: this.forced,
      running: this.events.filter((e) => e.running).map((e) => ({ name: e.name, t: Math.round(e.t * 100) / 100, phase: e.phase(), blocking: e.blocking })),
      cooldowns,
      history,
      outputs: {
        still: v(o.still),
        front: v(o.front),
        shadow: v(o.shadow),
        pulse: v(o.pulse),
        gaze: v(o.gaze),
        fog: v(o.fog),
        sky: v(o.sky),
        flies: v(o.flies),
        fliesAt: v(o.fliesAt),
        silence: o.silence,
        drone: o.drone,
        noteSeq: o.noteSeq,
        noteAzimuth: o.noteAzimuth,
        noteDistance: o.noteDistance,
      },
    }
  }

  // ------------------------------------------------------------------ internals

  private arrive(): void {
    const now = this.now
    this.arrived = true
    this.arrivedAt = now
    this.nextAt = now + lerp(SCHEDULE.firstGap[0], SCHEDULE.firstGap[1], this.rng())
    this.pulseAt = now + lerp(SCHEDULE.pulseFirst[0], SCHEDULE.pulseFirst[1], this.rng())
    this.lastStartAt = -Infinity
    this.lastFreeAt = -Infinity
    this.slotBusy = false
  }

  private blocked(): boolean {
    const evs = this.events
    for (let i = 0; i < evs.length; i++) if (evs[i].running && evs[i].blocking) return true
    return false
  }

  /** the two fronts share uInvFront */
  private conflicts(ev: WorldEvent): boolean {
    if (ev.running) return true
    if (ev.name === 'gust') return this.byName.ghostwave.running
    if (ev.name === 'ghostwave') return this.byName.gust.running
    return false
  }

  /** returns 1 when an event was started (and ticked) this frame */
  private schedule(ctx: EventContext): number {
    const now = this.now
    const busy = this.blocked()
    if (this.slotBusy && !busy) {
      this.slotBusy = false
      this.lastFreeAt = now
      this.nextAt = Math.max(this.lastStartAt + this.gapDrawn, now + SCHEDULE.quietAfter)
    }

    // debug: a forced event
    if (this.forced !== null && now >= this.forcedNotBefore && now - this.arrivedAt >= this.forcedDelay) {
      const ev = this.byName[this.forced]
      this.forced = null
      if (!this.conflicts(ev)) return this.begin(ev, ctx)
    }
    if (busy) return 0

    // the crimson pulse has priority once due (it keeps the global gap too)
    if (now >= this.pulseAt) {
      if (now >= this.lastStartAt + SCHEDULE.gap[0] && now >= this.lastFreeAt + SCHEDULE.pulseQuietAfter) {
        return this.begin(this.pulse, ctx)
      }
      return 0
    }
    if (now < this.nextAt || this.pulseAt - now < SCHEDULE.pulseQuietBefore) return 0

    // weighted choice among the eligible regular events
    const reg = this.regular
    let total = 0
    for (let i = 0; i < reg.length; i++) {
      const ev = reg[i]
      const ok = !ev.running && ev.name !== this.lastName && now >= ev.readyAt && ev.canStart(ctx)
      this.eligible[i] = ok ? 1 : 0
      if (ok) total += ev.weight
    }
    if (total <= 0) {
      this.nextAt = now + SCHEDULE.retry
      return 0
    }
    let r = this.rng() * total
    let pick = -1
    for (let i = 0; i < reg.length; i++) {
      if (!this.eligible[i]) continue
      pick = i
      r -= reg[i].weight
      if (r <= 0) break
    }
    return this.begin(reg[pick], ctx)
  }

  private begin(ev: WorldEvent, ctx: EventContext): number {
    const now = this.now
    ev.start(ctx, this.rng)
    this.lastName = ev.name
    this.lastStartAt = now
    this.gapDrawn = lerp(SCHEDULE.gap[0], SCHEDULE.gap[1], this.rng())
    this.slotBusy = true
    if (ev === this.pulse) this.pulseAt = now + lerp(SCHEDULE.pulseGap[0], SCHEDULE.pulseGap[1], this.rng())
    this.histName[this.histHead] = ev.name
    this.histAt[this.histHead] = now
    this.histHead = (this.histHead + 1) % HISTORY
    this.listener?.(ev.name, 'start', now)
    // first frame of the event (t = 0: every envelope is still exactly 0)
    if (!ev.tick(ctx, 0, this.out, 1)) {
      this.finish(ev)
      return 0
    }
    return 1
  }

  private finish(ev: WorldEvent): void {
    ev.running = false
    ev.blocking = false
    ev.readyAt = this.now + ev.cooldown
    this.listener?.(ev.name, 'end', this.now)
  }
}

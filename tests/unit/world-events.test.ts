import { describe, expect, it } from 'vitest'
import { EventScheduler, eventsActive, SCHEDULE } from '../../src/systems/world/events/scheduler'
import { applyEventOutputs } from '../../src/systems/world/events/apply'
import { moonInView } from '../../src/systems/world/events/geometry'
import {
  CHANNEL_DEFAULTS,
  createEventContext,
  EVENT_NAMES,
  V4_CHANNELS,
  type EventContext,
  type EventName,
  type EventOutputs,
} from '../../src/systems/world/events/types'
import { createWorldState, stepWorld } from '../../src/systems/world/worldState'
import { worldUniforms } from '../../src/systems/world/worldUniforms'

const DEG = Math.PI / 180

/** the blood moon low in the west-north-west, 17° high */
function setMoon(c: EventContext, azimuthDeg: number, elevDeg: number): void {
  const az = azimuthDeg * DEG
  const el = elevDeg * DEG
  c.moonX = Math.sin(az) * Math.cos(el)
  c.moonY = Math.sin(el)
  c.moonZ = -Math.cos(az) * Math.cos(el)
}

function makeCtx(): EventContext {
  const c = createEventContext()
  c.active = true
  c.camX = 1128
  c.camZ = -312
  c.yaw = 70 * DEG
  c.pitch = 0
  c.speed = 0.8
  const l = Math.hypot(0.94, 0.34)
  c.windX = 0.94 / l
  c.windZ = 0.34 / l
  setMoon(c, -70, 17)
  c.moonVis = 1
  c.fireflyActivity = 0.8
  return c
}

/** a wandering visitor: turning slowly, walking or standing, looking around */
function wander(c: EventContext, t: number, dt: number): void {
  c.yaw = 1.2 + 1.1 * Math.sin(t * 0.017) + 2.4 * Math.sin(t * 0.0023)
  c.pitch = 0.18 * Math.sin(t * 0.05)
  c.speed = Math.sin(t * 0.011) > -0.3 ? 1.8 : 0
  c.camX += -Math.sin(c.yaw) * c.speed * dt
  c.camZ += -Math.cos(c.yaw) * c.speed * dt
}

function amounts(o: EventOutputs): number[] {
  return [
    o.still.w,
    o.front.w,
    o.shadow.w,
    o.pulse.w,
    o.gaze.x,
    o.gaze.y,
    o.gaze.z,
    o.gaze.w,
    o.fog.w,
    o.sky.x,
    o.sky.z,
    o.flies.x,
    o.flies.y,
    o.flies.z,
    o.silence,
    o.drone,
  ]
}

function atDefaults(o: EventOutputs): boolean {
  for (const k of V4_CHANNELS) {
    const d = CHANNEL_DEFAULTS[k]
    const c = o[k]
    if (c.x !== d[0] || c.y !== d[1] || c.z !== d[2] || c.w !== d[3]) return false
  }
  return o.silence === 0 && o.drone === 0
}

interface Run {
  name: EventName
  start: number
  end: number
}

function simulate(seed: number, seconds: number, dt: number, onStep?: (s: EventScheduler, c: EventContext, t: number) => void) {
  const runs: Run[] = []
  const open = new Map<EventName, Run>()
  const s = new EventScheduler({
    seed,
    listener: (name, kind, now) => {
      if (kind === 'start') {
        const r = { name, start: now, end: Infinity }
        runs.push(r)
        open.set(name, r)
      } else {
        const r = open.get(name)
        if (r) r.end = now
        open.delete(name)
      }
    },
  })
  const c = makeCtx()
  const steps = Math.round(seconds / dt)
  for (let i = 0; i < steps; i++) {
    const t = i * dt
    wander(c, t, dt)
    s.step(c, dt)
    onStep?.(s, c, t)
  }
  return { s, runs }
}

describe('world events: gating', () => {
  it('never fires in the garden', () => {
    const starts: string[] = []
    const s = new EventScheduler({ seed: 7, listener: (n, k) => k === 'start' && starts.push(n) })
    const c = makeCtx()
    c.active = false
    for (let i = 0; i < 7200 * 10; i++) {
      wander(c, i * 0.1, 0.1)
      s.step(c, 0.1)
      if (!atDefaults(s.out)) throw new Error('output moved in the garden')
    }
    expect(starts).toEqual([])
    // a debug trigger in the garden is only queued: it waits for the Inverted World
    expect(s.trigger('pulse')).toBe(true)
    for (let i = 0; i < 600; i++) s.step(c, 0.1)
    expect(starts).toEqual([])
    c.active = true
    s.step(c, 0.1)
    expect(starts).toEqual(['pulse'])
  })

  it('never fires mid-transition, and the first event comes 40–90 s after arriving', () => {
    const w = createWorldState('garden')
    const starts: { name: string; at: number }[] = []
    const s = new EventScheduler({ seed: 11, listener: (n, k, now) => k === 'start' && starts.push({ name: n, at: now }) })
    const c = makeCtx()
    const dt = 1 / 60
    let arrivedAt = -1
    for (let i = 0; i < 60 * 200; i++) {
      stepWorld(w, 'inverted', dt, c.camX, c.camZ)
      c.active = eventsActive(w)
      if (w.transitioning) expect(c.active).toBe(false)
      if (c.active && arrivedAt < 0) arrivedAt = s.now + dt
      s.step(c, dt)
      if (w.transitioning) expect(atDefaults(s.out)).toBe(true)
    }
    expect(arrivedAt).toBeGreaterThan(7)
    expect(starts.length).toBeGreaterThan(0)
    const first = starts[0].at - arrivedAt
    expect(first).toBeGreaterThanOrEqual(SCHEDULE.firstGap[0] - 1e-6)
    expect(first).toBeLessThanOrEqual(SCHEDULE.firstGap[1] + 1e-6)
  })

  it('leaving the world fades everything out within 1.5 s and resets every channel exactly', () => {
    for (const name of EVENT_NAMES) {
      const s = new EventScheduler({ seed: 3 })
      const c = makeCtx()
      setMoon(c, 110, 17) // behind the camera: the moon may change
      s.trigger(name)
      // run into the heart of the event
      const into = name === 'pulse' ? 8 : name === 'vanish' ? 22 : 3
      for (let i = 0; i < into * 60; i++) s.step(c, 1 / 60)
      c.active = false
      let resetAt = -1
      for (let i = 0; i < 120; i++) {
        s.step(c, 1 / 60)
        if (resetAt < 0 && atDefaults(s.out)) resetAt = (i + 1) / 60
      }
      expect(resetAt, name).toBeGreaterThan(0)
      expect(resetAt, name).toBeLessThanOrEqual(1.5)
      expect(s.idle).toBe(true)
      // nothing is scheduled afterwards in the garden
      for (let i = 0; i < 6000; i++) {
        s.step(c, 0.1)
        if (!atDefaults(s.out)) throw new Error(`${name}: output moved after leaving`)
      }
    }
  })
})

describe('world events: scheduling over 2 hours', () => {
  const seeds = [1, 42, 2025]
  for (const seed of seeds) {
    it(`seed ${seed}: global gap, cool-downs, no repeats, pulse frequency`, () => {
      const { runs } = simulate(seed, 7200, 0.05)
      const regular = runs.filter((r) => r.name !== 'pulse')
      const pulses = runs.filter((r) => r.name === 'pulse')
      expect(regular.length).toBeGreaterThan(30)

      // first event 40–90 s after arriving (the simulation starts settled)
      expect(runs[0].start).toBeGreaterThanOrEqual(40)
      expect(runs[0].start).toBeLessThanOrEqual(90)

      const s = new EventScheduler({ seed })
      for (let i = 1; i < runs.length; i++) {
        // never the same event twice in a row
        expect(runs[i].name).not.toBe(runs[i - 1].name)
        // global minimum gap (start to start)
        expect(runs[i].start - runs[i - 1].start).toBeGreaterThanOrEqual(SCHEDULE.gap[0] - 1e-6)
      }
      // start-to-start spacing stays in the intended rhythm (~45–150 s)
      const spans = runs.slice(1).map((r, i) => r.start - runs[i].start)
      const mean = spans.reduce((a, b) => a + b, 0) / spans.length
      expect(mean).toBeGreaterThan(60)
      expect(mean).toBeLessThan(160)
      expect(Math.max(...spans)).toBeLessThan(300)

      // per-event cool-downs
      for (const name of EVENT_NAMES) {
        const mine = runs.filter((r) => r.name === name)
        const cd = s.get(name).cooldown
        for (let i = 1; i < mine.length; i++) expect(mine[i].start - mine[i - 1].end).toBeGreaterThanOrEqual(cd - 1e-6)
      }
      // variety: most of the catalogue shows up
      expect(new Set(regular.map((r) => r.name)).size).toBeGreaterThanOrEqual(9)

      // THE CRIMSON PULSE: never in the first 90 s, every ~4–9 minutes
      expect(pulses.length).toBeGreaterThanOrEqual(12)
      expect(pulses.length).toBeLessThanOrEqual(30)
      expect(pulses[0].start).toBeGreaterThanOrEqual(90)
      for (let i = 1; i < pulses.length; i++) {
        const gap = pulses[i].start - pulses[i - 1].start
        expect(gap).toBeGreaterThanOrEqual(SCHEDULE.pulseGap[0] - 1e-6)
        expect(gap).toBeLessThanOrEqual(SCHEDULE.pulseGap[1] + 90)
      }
    })
  }

  it('envelopes are continuous at 16 ms steps and rest exactly at 0 between events', () => {
    let prev: number[] | null = null
    let maxJump = 0
    let worst = ''
    const { runs } = simulate(9, 3600, 0.016, (s) => {
      const a = amounts(s.out)
      if (prev) {
        for (let i = 0; i < a.length; i++) {
          const j = Math.abs(a[i] - prev[i])
          if (j > maxJump) {
            maxJump = j
            worst = `channel ${i} at ${s.now.toFixed(2)}`
          }
        }
      }
      prev = a
      if (s.idle && !atDefaults(s.out)) throw new Error(`idle but not at defaults at ${s.now}`)
    })
    expect(runs.length).toBeGreaterThan(15)
    expect(maxJump, worst).toBeLessThan(0.05)
  })
})

describe('world events: individual events', () => {
  /** forces `name`, runs until it has ended (or `seconds`), checking continuity on the way */
  function runForced(name: EventName, c: EventContext, seconds: number, each?: (s: EventScheduler, t: number) => void) {
    const s = new EventScheduler({ seed: 5 })
    s.trigger(name)
    let prev = amounts(s.out)
    let maxJump = 0
    let peak = 0
    let endedAtDefaults: boolean | null = null
    const steps = Math.round(seconds / 0.016)
    for (let i = 0; i < steps; i++) {
      s.step(c, 0.016)
      if (i === 0) {
        // isolate the forced event: no regular event or pulse comes in
        s.nextAt = Infinity
        s.pulseAt = Infinity
      }
      const a = amounts(s.out)
      for (let k = 0; k < a.length; k++) {
        maxJump = Math.max(maxJump, Math.abs(a[k] - prev[k]))
        peak = Math.max(peak, Math.abs(a[k]))
      }
      prev = a
      each?.(s, (i + 1) * 0.016)
      if (endedAtDefaults === null && i > 0 && !s.get(name).running) endedAtDefaults = atDefaults(s.out)
    }
    return { s, maxJump, peak, endedAtDefaults }
  }

  for (const name of EVENT_NAMES) {
    it(`${name}: moves, stays continuous and returns exactly to its defaults`, () => {
      const c = makeCtx()
      setMoon(c, 110, 17) // behind the viewer
      let noteSeq = 0
      const { s, maxJump, peak, endedAtDefaults } = runForced(name, c, 150, (sc) => (noteSeq = sc.out.noteSeq))
      expect(s.get(name).running).toBe(false)
      expect(endedAtDefaults).toBe(true)
      expect(maxJump).toBeLessThan(0.05)
      if (name === 'note') expect(noteSeq).toBe(1)
      else expect(peak, name).toBeGreaterThan(0.3)
    })
  }

  it('the crimson pulse follows its choreography', () => {
    const c = makeCtx()
    const samples: Record<number, EventOutputs> = {}
    const want = [2, 7, 13, 23]
    runForced('pulse', c, 24, (s, t) => {
      for (const w of want) if (t >= w && !samples[w]) samples[w] = JSON.parse(JSON.stringify(s.out))
    })
    const a = samples[2]
    expect(a.gaze.w).toBeGreaterThan(0.2) // the moon brightens first
    expect(a.pulse.w).toBe(0)
    const b = samples[7] // the ring sweeps out from the player
    expect(b.pulse.z).toBeGreaterThan(100)
    expect(b.pulse.z).toBeLessThan(700)
    expect(b.pulse.w).toBeGreaterThan(0.1)
    expect(b.pulse.x).toBeCloseTo(c.camX, 5)
    expect(b.flies.x).toBe(1)
    expect(b.gaze.z).toBe(1)
    const m = samples[13] // eerily still
    expect(m.gaze.y).toBe(1)
    expect(m.gaze.z).toBe(1)
    expect(m.drone).toBe(1)
    expect(m.pulse.w).toBe(0)
    expect(m.pulse.z).toBe(700)
    expect(atDefaults(samples[23])).toBe(true)
  })

  it('the moon only changes (and changes back) while it is out of view', () => {
    const c = makeCtx()
    setMoon(c, 110, 17)
    c.yaw = 0 // looking north: the moon (azimuth 110°) is out of view
    expect(moonInView(c)).toBe(false)
    const s = new EventScheduler({ seed: 5 })
    s.trigger('moon')
    for (let i = 0; i < 60; i++) s.step(c, 1 / 60) // 1 s of change
    const z1 = s.out.sky.z
    expect(z1).toBeGreaterThan(0)
    expect(z1).toBeLessThan(1)
    c.yaw = -110 * DEG // look at the moon: frozen while observed
    expect(moonInView(c)).toBe(true)
    for (let i = 0; i < 600; i++) s.step(c, 1 / 60)
    expect(s.out.sky.z).toBe(z1)
    c.yaw = 0
    for (let i = 0; i < 120; i++) s.step(c, 1 / 60)
    expect(s.out.sky.z).toBe(1)
    // hold, then watch it: it never switches back while observed
    c.yaw = -110 * DEG
    for (let i = 0; i < 120 * 60; i++) s.step(c, 1 / 60)
    expect(s.out.sky.z).toBe(1)
    c.yaw = 0
    for (let i = 0; i < 4 * 60; i++) s.step(c, 1 / 60)
    expect(s.get('moon').running).toBe(false)
    expect(atDefaults(s.out)).toBe(true)
  })

  it('lights vanish only near the player, flowers-behind only while slow', () => {
    const c = makeCtx()
    const s = new EventScheduler({ seed: 5 })
    c.speed = 5
    expect(s.get('gaze').canStart(c)).toBe(false)
    c.speed = 1
    expect(s.get('gaze').canStart(c)).toBe(true)
    c.fireflyActivity = 0
    expect(s.get('vanish').canStart(c)).toBe(false)
  })

  it('publishes into the world uniforms and cues, and back to the garden defaults', () => {
    const c = makeCtx()
    const s = new EventScheduler({ seed: 5 })
    const cues = createWorldState('inverted').cues
    s.trigger('pulse')
    for (let i = 0; i < 8 * 60; i++) s.step(c, 1 / 60)
    applyEventOutputs(s.out, cues)
    expect(worldUniforms.uInvPulse.value.z).toBeGreaterThan(0)
    expect(worldUniforms.uInvGaze.value.w).toBeGreaterThan(0)
    expect(cues.pulse).toBeGreaterThan(0)
    for (let i = 0; i < 20 * 60; i++) s.step(c, 1 / 60)
    applyEventOutputs(s.out, cues)
    expect(worldUniforms.uInvPulse.value.toArray()).toEqual([0, 0, 0, 0])
    expect(worldUniforms.uInvGaze.value.toArray()).toEqual([0, 0, 0, 0])
    expect(worldUniforms.uInvFlies.value.toArray()).toEqual([0, 0, 0, 0])
    expect(worldUniforms.uInvStill.value.toArray()).toEqual([0, 0, 1, 0])
    expect(worldUniforms.uInvFliesAt.value.toArray()).toEqual([0, 0, 1, 0])
    expect(cues.pulse).toBe(0)
    expect(cues.silence).toBe(0)
    s.trigger('note')
    s.step(c, 1 / 60)
    applyEventOutputs(s.out, cues)
    expect(cues.noteSeq).toBe(1)
    expect(cues.noteDistance).toBeGreaterThanOrEqual(60)
    expect(cues.noteDistance).toBeLessThanOrEqual(200)
  })
})

import { GARDEN_MOTIF, GARDEN_MOTIF_BPM } from '../motif'
import type { PhaseWeights } from '../mix'

/**
 * Pure logic of the Inverted World score (unit-tested): equal-power staging of the
 * transition, time-of-day mood, the corrupted garden motif, the slowly drifting
 * corrupted pad harmony and the randomised event scheduler with memory / cool-downs.
 */
export type Rng = () => number

const HALF_PI = Math.PI / 2

function sat(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

/** Equal-power fade-in / fade-out (eqIn² + eqOut² = 1). */
export function eqIn(x: number): number {
  return Math.sin(sat(x) * HALF_PI)
}
export function eqOut(x: number): number {
  return Math.cos(sat(x) * HALF_PI)
}

/** Smooth bump: 0 outside (a, b), 1 at the centre, C1-continuous. */
export function bump(x: number, a: number, b: number): number {
  if (x <= a || x >= b) return 0
  const s = Math.sin((Math.PI * (x - a)) / (b - a))
  return s * s
}

// ---------------------------------------------------------------- staging

export interface StageInput {
  blend: number
  hush: number
  fracture: number
  settle: number
  /** +1 entering the Inverted World, -1 leaving, 0 settled */
  direction: number
  transitioning: boolean
  silence: number
  pulse: number
}

/** Layer group targets 0..1 (the engine-side levels multiply these). */
export interface Staging {
  /** silence cue duck of the whole score (never fully 0: "near silence") */
  master: number
  /** low rumble: emerges first (stage 1), part of the bed afterwards */
  rumble: number
  /** drone bed (corrupted pad) */
  drone: number
  /** 0..1 how muffled the bed is (hush closes its filter) */
  muffle: number
  /** eerie transition ambience: reversed swells, metallic shimmer (fracture) */
  eerie: number
  /** the living score: motif, strings, whispers, wind, landscape events */
  full: number
  /** deep cinematic swell as the blood moon emerges (entering, blend ≈ 0.5–0.8) */
  swell: number
  /** crimson-pulse drone */
  pulseDrone: number
  /** everything except the pulse drone fades out while the pulse holds */
  pulseDuck: number
  /** thunder gate (lightning only exists in the Inverted World) */
  thunder: number
}

export function createStaging(): Staging {
  return { master: 0, rumble: 0, drone: 0, muffle: 0, eerie: 0, full: 0, swell: 0, pulseDrone: 0, pulseDuck: 1, thunder: 0 }
}

/**
 * Transition staging from the world envelopes. Pure and continuous in every input
 * (direction only scales the swell, which the engine glides), so rewinding mid-way
 * never jumps. Entering: rumble (hush) → eerie (fracture) → drone + swell (blend) →
 * full score (settle). Leaving drains in reverse: full score (hush) → eerie → drone
 * (blend) → rumble (settle) → near silence the garden fills.
 */
export function computeStaging(i: StageInput, out: Staging): Staging {
  const b = sat(i.blend)
  const h = sat(i.hush)
  const f = sat(i.fracture)
  const pb = eqIn(b)
  out.rumble = Math.min(1, 0.6 * pb + 0.7 * eqIn(h) * (1 - 0.45 * b))
  out.drone = pb * (1 - 0.5 * h)
  out.muffle = h
  out.eerie = eqIn(f)
  out.full = pb * eqOut(h)
  const entering = i.direction > 0 ? 1 : i.direction < 0 ? 0.2 : 0
  out.swell = i.transitioning ? bump(b, 0.28, 1.0) * entering : 0
  out.pulseDrone = eqIn(i.pulse) * pb
  out.pulseDuck = eqOut(i.pulse)
  out.thunder = pb
  out.master = 0.04 + 0.96 * eqOut(i.silence)
  return out
}

// ---------------------------------------------------------------- time of day

export interface DayMood {
  /** morning: cold, airy, fog-muffled */
  cold: number
  /** afternoon: storm pressure */
  storm: number
  /** sunset: crimson swell, the motif more present */
  crimson: number
  /** night: the strongest */
  night: number
}

export function createMood(): DayMood {
  return { cold: 0, storm: 0, crimson: 0, night: 1 }
}

export function dayMood(p: PhaseWeights, out: DayMood): DayMood {
  out.cold = sat(p.dawn * 0.75 + p.morning)
  out.storm = sat(p.afternoon + p.golden * 0.55)
  out.crimson = sat(p.sunset + p.golden * 0.45 + p.twilight * 0.45)
  out.night = sat(p.night + p.twilight * 0.55 + p.dawn * 0.25)
  return out
}

// ---------------------------------------------------------------- corrupted motif

export interface CorruptNote {
  midi: number
  /** start (s) from the phrase start */
  time: number
  /** ring length (s) before the next event (the tine keeps ringing) */
  len: number
  vel: number
  /** cents */
  detune: number
  /** cents of downward sag over the note (music box winding down) */
  sag: number
  /** index of the source note in GARDEN_MOTIF */
  source: number
}

/** Tempo factor of the corrupted motif (slowed to ~0.6×). */
export const MOTIF_SLOW = 0.6

/**
 * Minor / tritone alterations: B → B♭, A → A♭, E → E♭, D → D♭ (the tritone of G),
 * the final G sometimes left hanging on F♯ (never comes home).
 */
function alter(note: number, isLast: boolean, rng: Rng, intensity: number): number {
  const pc = note % 12
  if (pc === 11) return rng() < 0.85 ? note - 1 : note
  if (pc === 9) return rng() < 0.35 + 0.25 * intensity ? note - 1 : note
  if (pc === 4) return rng() < 0.6 ? note - 1 : note
  if (pc === 2) return rng() < 0.18 + 0.2 * intensity ? note - 1 : note
  if (pc === 7 && isLast) return rng() < 0.3 + 0.2 * intensity ? note - 1 : note
  return note
}

/** One corrupted pitch (for isolated notes, e.g. the distant music-box note cue). */
export function corruptPitch(note: number, rng: Rng): number {
  return alter(note, false, rng, 0.5)
}

/**
 * A new corruption of GARDEN_MOTIF every call: slowed ~0.6× with rubato, minor /
 * tritone alterations, notes occasionally missing (never the first, never two in a
 * row) or hanging (a long pause after them), sometimes winding down at the end
 * (tempo stretches, pitch sags). Writes into `out` and returns the note count.
 */
export function corruptMotif(rng: Rng, intensity: number, out: CorruptNote[]): number {
  const k = sat(intensity)
  const beat = 60 / (GARDEN_MOTIF_BPM * MOTIF_SLOW)
  const windDown = rng() < 0.25 + 0.2 * k
  const baseDetune = -(22 + rng() * 26)
  let time = 0
  let count = 0
  let missedPrev = false
  const last = GARDEN_MOTIF.length - 1
  for (let i = 0; i <= last; i++) {
    const src = GARDEN_MOTIF[i]
    const progress = i / last
    const stretch = windDown ? 1 + 0.9 * progress * progress : 1
    const len = src.len * beat * stretch * (0.92 + rng() * 0.16)
    const missing: boolean = i > 0 && !missedPrev && rng() < 0.1 + 0.12 * k
    const hang: boolean = !missing && rng() < 0.12 + 0.1 * k
    if (!missing) {
      let n = out[count]
      if (!n) {
        n = { midi: 0, time: 0, len: 0, vel: 0, detune: 0, sag: 0, source: 0 }
        out[count] = n
      }
      n.midi = alter(src.note, i === last, rng, k)
      n.time = time
      n.len = len
      n.vel = src.vel * (0.7 + rng() * 0.3)
      n.detune = baseDetune + (rng() - 0.5) * 24 - (windDown ? 60 * progress * progress : 0)
      n.sag = windDown && i >= last - 1 ? -(40 + rng() * 60) : rng() < 0.12 ? -(10 + rng() * 25) : 0
      n.source = i
      count++
    }
    missedPrev = missing
    time += len + (hang ? beat * (0.6 + rng() * 1.1) : 0)
  }
  return count
}

/** Phrase length (s) of a corrupted motif (last start + its ring). */
export function motifSpan(notes: readonly CorruptNote[], count: number): number {
  let end = 0
  for (let i = 0; i < count; i++) end = Math.max(end, notes[i].time + notes[i].len)
  return end
}

// ---------------------------------------------------------------- harmony

/**
 * Corrupted pad chords (semitones above G2 = 98 Hz for the low / middle / high voice).
 * The garden pad is G–D–A = [0, 7, 14]; here its A sinks, its D slides to D♭ (the
 * tritone), B♭ creeps in.
 */
export const CHORDS: readonly (readonly [number, number, number])[] = [
  [0, 7, 13], // G  D  A♭  — the garden pad with its A sunk a semitone
  [0, 6, 13], // G  D♭ A♭
  [0, 6, 14], // G  D♭ A   — a tritone under the garden's A
  [0, 3, 13], // G  B♭ A♭
  [0, 3, 6], //  G  B♭ D♭  — diminished
  [-1, 6, 13], // F♯ D♭ A♭  — the root itself sinks
]

/** Next chord: smooth voice leading (≤ 3 semitones per voice), never one of the last two. */
export function nextChord(current: number, previous: number, rng: Rng): number {
  const cur = CHORDS[current]
  const options: number[] = []
  for (let i = 0; i < CHORDS.length; i++) {
    if (i === current || i === previous) continue
    const c = CHORDS[i]
    if (Math.abs(c[0] - cur[0]) <= 3 && Math.abs(c[1] - cur[1]) <= 3 && Math.abs(c[2] - cur[2]) <= 8) options.push(i)
  }
  if (!options.length) return (current + 1) % CHORDS.length
  return options[Math.floor(rng() * options.length) % options.length]
}

// ---------------------------------------------------------------- events

export const EVENT_KINDS = ['motif', 'piano', 'strings', 'whisper', 'metal', 'knock', 'groan', 'creak', 'breath', 'farThunder'] as const
export type EventKind = (typeof EVENT_KINDS)[number]

export interface EventSpec {
  /** events per minute at weight 1 */
  rate: number
  /** minimum seconds between two events of this kind (jittered 0.85–1.5×) */
  cooldown: number
}

export const EVENT_SPECS: Record<EventKind, EventSpec> = {
  motif: { rate: 1.5, cooldown: 30 },
  piano: { rate: 1.3, cooldown: 14 },
  strings: { rate: 1.4, cooldown: 16 },
  whisper: { rate: 0.7, cooldown: 38 },
  metal: { rate: 0.7, cooldown: 28 },
  knock: { rate: 0.4, cooldown: 60 },
  groan: { rate: 0.32, cooldown: 75 },
  creak: { rate: 0.55, cooldown: 30 },
  breath: { rate: 0.14, cooldown: 150 },
  farThunder: { rate: 1.1, cooldown: 18 },
}

export type EventWeights = Record<EventKind, number>

export function createEventWeights(): EventWeights {
  return { motif: 0, piano: 0, strings: 0, whisper: 0, metal: 0, knock: 0, groan: 0, creak: 0, breath: 0, farThunder: 0 }
}

/** Event weights from the day mood and the staging (0 while the score is hushed). */
export function eventWeights(m: DayMood, full: number, reduced: boolean, out: EventWeights): EventWeights {
  const g = full > 0.2 ? full : 0
  out.motif = g * (0.45 * m.cold + 0.5 * m.storm + 1.45 * m.crimson + 1.0 * m.night)
  out.piano = g * (0.8 * m.cold + 0.6 * m.storm + 0.9 * m.crimson + 1.0 * m.night)
  out.strings = g * (0.7 * m.cold + 0.8 * m.storm + 1.3 * m.crimson + 1.0 * m.night)
  out.whisper = g * (0.2 * m.cold + 0.12 * m.storm + 0.4 * m.crimson + 1.0 * m.night)
  out.metal = g * (0.95 * m.cold + 0.6 * m.storm + 0.6 * m.crimson + 0.8 * m.night)
  out.knock = g * (0.3 * m.cold + 0.4 * m.storm + 0.5 * m.crimson + 1.0 * m.night)
  out.groan = g * (0.3 * m.cold + 0.6 * m.storm + 0.5 * m.crimson + 0.9 * m.night)
  out.creak = g * (0.6 * m.cold + 0.8 * m.storm + 0.6 * m.crimson + 0.9 * m.night)
  out.breath = reduced ? 0 : g * (0.05 * m.cold + 0.2 * m.crimson + 1.0 * m.night)
  out.farThunder = g * (0.15 * m.cold + 1.0 * m.storm + 0.35 * m.crimson + 0.15 * m.night)
  return out
}

/**
 * Randomised event scheduler with memory: Poisson arrivals per kind, per-kind
 * jittered cool-downs, a global minimum gap, a strong penalty on kinds heard among
 * the last two events, and a slowly rising urge after a long quiet spell.
 */
export class EventScheduler {
  private readonly next: Record<string, number> = {}
  private readonly history: EventKind[] = []
  private lastAny = -1e9
  private readonly rates = new Float64Array(EVENT_KINDS.length)
  private readonly rng: Rng
  private readonly specs: Record<EventKind, EventSpec>
  private readonly minGap: number

  constructor(rng: Rng, specs: Record<EventKind, EventSpec> = EVENT_SPECS, minGap = 3) {
    this.rng = rng
    this.specs = specs
    this.minGap = minGap
    for (const k of EVENT_KINDS) this.next[k] = 0
  }

  /** Allow an event of `kind` no earlier than `at` (e.g. while a phrase still plays). */
  hold(kind: EventKind, at: number): void {
    this.next[kind] = Math.max(this.next[kind], at)
  }

  /** Returns the kind to fire now (and records it), or null. */
  tick(now: number, dt: number, w: EventWeights): EventKind | null {
    if (now - this.lastAny < this.minGap || dt <= 0) return null
    const quiet = Math.min(1, Math.max(0, (now - this.lastAny - 25) / 50))
    let total = 0
    for (let i = 0; i < EVENT_KINDS.length; i++) {
      const k = EVENT_KINDS[i]
      let r = 0
      const wk = w[k]
      if (wk > 0 && now >= this.next[k]) {
        r = (this.specs[k].rate / 60) * wk * (1 + quiet)
        const h = this.history
        if (h[h.length - 1] === k) r *= 0.12
        else if (h[h.length - 2] === k) r *= 0.35
      }
      this.rates[i] = r
      total += r
    }
    if (total <= 0 || this.rng() >= 1 - Math.exp(-total * dt)) return null
    let pick = this.rng() * total
    let chosen = EVENT_KINDS.length - 1
    for (let i = 0; i < EVENT_KINDS.length; i++) {
      pick -= this.rates[i]
      if (pick < 0 && this.rates[i] > 0) {
        chosen = i
        break
      }
    }
    while (this.rates[chosen] <= 0 && chosen > 0) chosen--
    const kind = EVENT_KINDS[chosen]
    this.lastAny = now
    this.next[kind] = now + this.specs[kind].cooldown * (0.85 + this.rng() * 0.65)
    this.history.push(kind)
    if (this.history.length > 4) this.history.shift()
    return kind
  }
}

// ---------------------------------------------------------------- cues & space

/** World position (x, z) at `distance` along a world azimuth (atan2(x, -z): 0 = north/-Z, +π/2 = east/+X). */
export function azimuthToWorld(camX: number, camZ: number, azimuth: number, distance: number, out: { x: number; z: number }): { x: number; z: number } {
  out.x = camX + Math.sin(azimuth) * distance
  out.z = camZ - Math.cos(azimuth) * distance
  return out
}

export interface ThunderShape {
  /** seconds after the flash */
  delay: number
  /** linear gain 0..1 (before the layer level) */
  gain: number
  /** low-pass cutoff (Hz): far and weak thunder is dark */
  cutoff: number
  /** playback rate (size of the roll) */
  rate: number
}

/** Distant rolling thunder: delay = distance / 343, never a crack next to the ear. */
export function thunderShape(distance: number, power: number, reduced: boolean, out: ThunderShape): ThunderShape {
  const d = Math.max(0, distance)
  const p = sat(power)
  out.delay = d / 343
  const far = Math.min(1, Math.max(0.22, 1.25 - d / 3200))
  out.gain = (0.3 + 0.7 * p) * far * (reduced ? 0.6 : 1)
  out.cutoff = (170 + 950 * p * Math.min(1, Math.max(0.15, 1 - d / 3500))) * (reduced ? 0.7 : 1)
  out.rate = 0.82 + 0.22 * (1 - p)
  return out
}

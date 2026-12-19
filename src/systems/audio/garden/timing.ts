/**
 * Audio-clock scheduling rules and crossfade laws of the garden soundscape (pure,
 * unit-tested: tests/unit/audio-timing.test.ts).
 *
 * Events are planned on the AudioContext clock, LOOKAHEAD seconds ahead of
 * `ctx.currentTime`, by the ~20 Hz engine update (independent of the frame rate). A
 * main-thread stall only delays planning: an event whose time has already come is
 * either moved to `now + MIN_LEAD` (slightly late, but intact: its envelope starts at 0)
 * or dropped when it is more than MAX_LATE late. No curve ever starts in the past.
 */
export const LOOKAHEAD = 0.6
export const MIN_LEAD = 0.04
export const MAX_LATE = 0.35

/** Start time for an event planned at `at` given the audio clock `now`, or -1 to skip it. */
export function eventStart(at: number, now: number, minLead = MIN_LEAD, maxLate = MAX_LATE): number {
  if (at >= now + minLead) return at
  if (at < now - maxLate) return -1
  return now + minLead
}

/** True when an event planned at `at` falls inside the planning window. */
export function isDue(at: number, now: number, lookahead = LOOKAHEAD): boolean {
  return at < now + lookahead
}

/** Equal-power crossfade: gain of the side fading OUT as x goes 0 → 1. */
export function fadeOutGain(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return Math.cos(t * Math.PI * 0.5)
}

/** Equal-power crossfade: gain of the side fading IN as x goes 0 → 1. */
export function fadeInGain(x: number): number {
  const t = Math.min(1, Math.max(0, x))
  return Math.sin(t * Math.PI * 0.5)
}

/**
 * How much of the GARDEN is audible during / after a world transition. The engine
 * attenuates only the garden side with these values; the Inverted score stages its own
 * entrance (no double attenuation).
 */
export interface GardenWorldMix {
  /** wind, rustle, birds, insects, crickets, owl, steps (0 = silent) */
  nature: number
  /** garden music (night pad + motif) gain, equal-power against the Inverted score */
  music: number
  /** garden music low-pass (Hz): ~12 kHz open … ~350 Hz muffled by the hush */
  musicCutoff: number
  /** event layers may start new voices (birds stop spawning first) */
  spawn: boolean
  /** every garden event layer is idle (settled Inverted World): skip their scheduling */
  idle: boolean
}

export const MUSIC_OPEN_HZ = 12000
export const MUSIC_MUFFLED_HZ = 350

export function createGardenWorldMix(): GardenWorldMix {
  return { nature: 1, music: 1, musicCutoff: MUSIC_OPEN_HZ, spawn: true, idle: false }
}

/**
 * blend 0 garden … 1 inverted (global, eased), hush 0..1 (stage 1, back to 0 with the
 * settle). Entering: nature fades with the hush, the music is muffled by the hush and
 * fades out (equal power) with the blend. Returning: the music fades back in under the
 * hush, nature and clarity return as the hush releases during the settle.
 */
export function gardenWorldMix(blend: number, hush: number, out: GardenWorldMix): GardenWorldMix {
  const b = Math.min(1, Math.max(0, blend))
  const h = Math.min(1, Math.max(0, hush))
  out.nature = (1 - h) * (1 - b)
  out.music = fadeOutGain(b)
  out.musicCutoff = MUSIC_OPEN_HZ * Math.pow(MUSIC_MUFFLED_HZ / MUSIC_OPEN_HZ, h)
  out.spawn = out.nature > 0.85
  out.idle = out.nature < 1e-3 && b > 0.999
  return out
}

/**
 * Slow breathing of the night pad partials: a sum of two very slow sines per partial
 * (incommensurate rates, phase-spread so the partials never dip together). Pure model
 * of the LFO oscillators the engine connects to the partial gains.
 */
export const PAD_BREATH = [
  { base: 0.72, rates: [0.031, 0.0127], depths: [0.1, 0.06], phases: [0, 1.9] },
  { base: 0.72, rates: [0.0237, 0.0093], depths: [0.09, 0.07], phases: [2.1, 4.4] },
  { base: 0.7, rates: [0.0411, 0.0151], depths: [0.09, 0.06], phases: [4.2, 0.7] },
] as const

export function padBreath(partial: number, t: number): number {
  const p = PAD_BREATH[partial]
  let g = p.base
  for (let k = 0; k < p.rates.length; k++) g += p.depths[k] * Math.sin(2 * Math.PI * p.rates[k] * t + p.phases[k])
  return g
}

import { Vector3 } from 'three'
import { MonotoneTrack } from '../../utils/monotoneSpline'
import { TAU, mulberry32, saturate, smoothstep } from '../../utils/math'
import type { WorldAudioCues } from './worldState'

/**
 * Distant lightning of the Inverted World: random flashes deep inside the clouds,
 * 2–9 km away, with soft double/triple flicker envelopes (never harsh strobing).
 *
 *  - Only while the world blend is above 0.5 — never in the garden.
 *  - Strikes form a Poisson process whose rate follows the hour (afternoon storms and
 *    the night are the most active), with a minimum gap between strikes.
 *  - reducedEffects: a single soft flash at half intensity, and rarer.
 *  - Deterministic for a given seed (mulberry32); no allocations per step.
 *
 * Outputs: `intensity` (0..1) and `direction` (unit, toward the flash) → uInvLightning
 * (sky glow inside the clouds) and a brief ambient/sky brightening (environment.ts);
 * each strike raises cues.thunderSeq++ with azimuth / distance / power for the score.
 */
export const LIGHTNING = {
  /** no lightning at or below this world blend */
  minBlend: 0.5,
  /** full rate from this blend */
  fullBlend: 0.9,
  minDistance: 2000,
  maxDistance: 9000,
  /** flash altitude above the viewer (inside the cloud layer, m) */
  minAltitude: 1500,
  maxAltitude: 2400,
  /** seconds between two strikes at least */
  minGap: 5,
  /** rate multiplier with reduced effects (rarer) */
  reducedRate: 0.4,
  /** peak intensity with reduced effects */
  reducedPeak: 0.5,
} as const

/** (hour, strikes per minute) in the settled Inverted World. */
const RATE_KEYS: readonly [number, number][] = [
  [0.0, 1.5],
  [3.5, 1.0],
  [6.0, 0.35],
  [9.0, 0.4],
  [12.0, 1.2],
  [14.5, 2.4],
  [16.5, 1.6],
  [18.6, 0.7],
  [20.5, 1.1],
  [22.5, 1.6],
]

function buildRateTrack(): MonotoneTrack {
  const keys = [...RATE_KEYS].sort((a, b) => a[0] - b[0])
  const first = keys[0]
  const last = keys[keys.length - 1]
  const knots = [last[0] - 24, ...keys.map((k) => k[0]), first[0] + 24]
  const rows = [[last[1]], ...keys.map((k) => [k[1]]), [first[1]]]
  return new MonotoneTrack(knots, rows)
}

const rateTrack = buildRateTrack()
const _rate = new Float64Array(1)

/** Strikes per minute at `hour` in the settled Inverted World (full effects). */
export function lightningRate(hour: number): number {
  rateTrack.evaluate(((hour % 24) + 24) % 24, _rate)
  return Math.max(0, _rate[0])
}

const MAX_FLICKERS = 3

export interface LightningState {
  /** seeded generator in [0, 1) */
  readonly random: () => number
  /** accumulated hazard since the last strike, and the threshold of the next one */
  hazard: number
  threshold: number
  /** seconds since the last strike started */
  sinceStrike: number
  /** a strike is playing */
  active: boolean
  /** seconds since the current strike started */
  t: number
  /** sub-flashes of the current strike (1..3): start (s), peak, attack (s), decay (s) */
  count: number
  readonly start: Float64Array
  readonly peak: Float64Array
  readonly attack: Float64Array
  readonly decay: Float64Array
  /** current strike: power 0..1, azimuth (rad, 0 = north/-Z, +π/2 = east/+X), distance (m) */
  power: number
  azimuth: number
  distance: number
  /** unit vector toward the current flash */
  readonly direction: Vector3
  /** current flash intensity 0..1 (output) */
  intensity: number
  /** strikes so far */
  strikes: number
}

function nextThreshold(random: () => number): number {
  return -Math.log(1 - random())
}

export function createLightning(seed = 0x1a6e7): LightningState {
  const random = mulberry32(seed)
  return {
    random,
    hazard: 0,
    threshold: nextThreshold(random),
    sinceStrike: LIGHTNING.minGap,
    active: false,
    t: 0,
    count: 0,
    start: new Float64Array(MAX_FLICKERS),
    peak: new Float64Array(MAX_FLICKERS),
    attack: new Float64Array(MAX_FLICKERS),
    decay: new Float64Array(MAX_FLICKERS),
    power: 0,
    azimuth: 0,
    distance: LIGHTNING.maxDistance,
    direction: new Vector3(0, 1, 0),
    intensity: 0,
    strikes: 0,
  }
}

function strike(s: LightningState, reduced: boolean, cues: WorldAudioCues | null): void {
  const r = s.random
  const L = LIGHTNING
  s.azimuth = r() * TAU
  // more distant strikes are more likely (area grows with distance)
  s.distance = L.minDistance + (L.maxDistance - L.minDistance) * Math.sqrt(r())
  const altitude = L.minAltitude + (L.maxAltitude - L.minAltitude) * r()
  const elev = Math.atan2(altitude, s.distance)
  const c = Math.cos(elev)
  s.direction.set(Math.sin(s.azimuth) * c, Math.sin(elev), -Math.cos(s.azimuth) * c)
  const near = 1 - (s.distance - L.minDistance) / (L.maxDistance - L.minDistance)
  s.power = saturate((0.55 + 0.45 * r()) * (0.45 + 0.55 * near))

  if (reduced) {
    // one soft, slow flash at half intensity
    s.count = 1
    s.start[0] = 0
    s.peak[0] = L.reducedPeak
    s.attack[0] = 0.18
    s.decay[0] = 0.55
  } else {
    // a soft double or triple flicker: each pulse ramps in (no instant edges) and the
    // next starts before the previous has died away, so the light never strobes to black
    s.count = r() < 0.55 ? 2 : 3
    let t0 = 0
    for (let i = 0; i < s.count; i++) {
      s.start[i] = t0
      s.peak[i] = i === 0 ? 1 : 0.4 + 0.45 * r()
      s.attack[i] = 0.045 + 0.04 * r()
      s.decay[i] = 0.16 + 0.16 * r()
      t0 += 0.13 + 0.16 * r()
    }
  }
  s.active = true
  s.t = 0
  s.sinceStrike = 0
  s.strikes++
  if (cues) {
    cues.thunderSeq++
    cues.thunderAzimuth = s.azimuth
    cues.thunderDistance = s.distance
    cues.thunderPower = s.power * (reduced ? L.reducedPeak : 1)
  }
}

function envelope(s: LightningState): number {
  let v = 0
  let alive = false
  for (let i = 0; i < s.count; i++) {
    const u = s.t - s.start[i]
    if (u < 0) {
      alive = true
      continue
    }
    const a = s.attack[i]
    let e: number
    if (u < a) {
      const k = Math.sin((u / a) * Math.PI * 0.5)
      e = k * k
    } else {
      e = Math.exp(-(u - a) / s.decay[i])
    }
    if (e > 0.002 || u < a) alive = true
    v = Math.max(v, e * s.peak[i])
  }
  if (!alive) s.active = false
  return v
}

/**
 * Advances the lightning by dt seconds (real time). Returns the flash intensity 0..1
 * (also in `s.intensity`). `cues` receives the thunder cue of each new strike.
 */
export function stepLightning(
  s: LightningState,
  dt: number,
  hour: number,
  blend: number,
  reduced: boolean,
  cues: WorldAudioCues | null,
): number {
  const step = Math.min(Math.max(dt, 0), 0.1)
  const gate = blend > LIGHTNING.minBlend ? smoothstep(LIGHTNING.minBlend, LIGHTNING.fullBlend, blend) : 0
  s.sinceStrike += step
  if (s.active) s.t += step

  if (gate > 0) {
    const perSecond = (lightningRate(hour) / 60) * gate * (reduced ? LIGHTNING.reducedRate : 1)
    s.hazard += perSecond * step
    if (!s.active && s.sinceStrike >= LIGHTNING.minGap && s.hazard >= s.threshold) {
      s.hazard = 0
      s.threshold = nextThreshold(s.random)
      strike(s, reduced, cues)
    }
  }

  // the flash dies with the world: never any light at blend <= 0.5
  s.intensity = s.active ? saturate(envelope(s) * s.power * gate) : 0
  return s.intensity
}

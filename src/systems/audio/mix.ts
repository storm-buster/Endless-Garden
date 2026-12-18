import { clamp, saturate, smoothstep } from '../../utils/math'

/**
 * Soundscape mix curves (pure, unit-tested). Every layer target is a smooth function
 * of the day phases (which are smooth, normalised windows of the hour) plus wind and
 * camera, so scrubbing the time slider can never produce a sudden change; the engine
 * additionally glides every parameter with setTargetAtTime.
 */
export interface PhaseWeights {
  dawn: number
  morning: number
  afternoon: number
  golden: number
  sunset: number
  twilight: number
  night: number
}

export interface MixInput {
  phases: PhaseWeights
  windStrength: number
  windGust: number
  /** 0..1 rolling grass wave at the listener (windWave) */
  windWave: number
  /** horizontal camera speed (m/s) */
  speed: number
  /** 0..1: walking on the ground (explore mode, not airborne) */
  onFoot: number
  /** camera height above the terrain (m) */
  altitude: number
}

export interface MixTargets {
  windBody: number
  windAir: number
  windAirFreq: number
  rustle: number
  /** bird activity 0..1 (scheduling density) */
  birds: number
  /** share of melodic dusk songs among birds 0..1 */
  birdsEvening: number
  insects: number
  crickets: number
  /** 0..1 → number of near, individually placed crickets */
  cricketsNear: number
  nightPad: number
  /** owl call likelihood 0..1 */
  owl: number
  steps: number
}

type Curve = Record<keyof PhaseWeights, number>

const BIRDS: Curve = { dawn: 1, morning: 0.85, afternoon: 0.5, golden: 0.55, sunset: 0.3, twilight: 0.06, night: 0 }
const EVENING_SONG: Curve = { dawn: 0.45, morning: 0.2, afternoon: 0.15, golden: 0.6, sunset: 0.9, twilight: 1, night: 1 }
const INSECTS: Curve = { dawn: 0.05, morning: 0, afternoon: 0.1, golden: 0.3, sunset: 0.75, twilight: 1, night: 0.35 }
const CRICKETS: Curve = { dawn: 0.3, morning: 0, afternoon: 0, golden: 0, sunset: 0.15, twilight: 0.55, night: 1 }
const CRICKETS_NEAR: Curve = { dawn: 0.15, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0.4, night: 1 }
const NIGHT_PAD: Curve = { dawn: 0.25, morning: 0, afternoon: 0, golden: 0, sunset: 0.1, twilight: 0.55, night: 1 }
const OWL: Curve = { dawn: 0, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0.25, night: 1 }
const WIND_CALM: Curve = { dawn: 0.8, morning: 1, afternoon: 1, golden: 0.95, sunset: 0.9, twilight: 0.8, night: 0.7 }

export function weigh(p: PhaseWeights, c: Curve): number {
  return (
    p.dawn * c.dawn +
    p.morning * c.morning +
    p.afternoon * c.afternoon +
    p.golden * c.golden +
    p.sunset * c.sunset +
    p.twilight * c.twilight +
    p.night * c.night
  )
}

export function computeMix(i: MixInput, out: MixTargets): MixTargets {
  const p = i.phases
  const gust = saturate(i.windGust)
  const strength = saturate(i.windStrength)
  const high = clamp(i.altitude, 0, 10)
  const calm = weigh(p, WIND_CALM)
  const base = (0.5 + 0.45 * strength + 0.5 * gust) * calm * (1 + 0.06 * high)
  out.windBody = 0.6 * base
  out.windAir = 0.42 * base * (0.55 + 0.9 * gust)
  out.windAirFreq = 420 + 950 * gust + 320 * strength

  // grass close to the ears: fades as the camera rises above the meadow
  const nearGrass = 1 - 0.65 * smoothstep(1.5, 7, high)
  const wave = saturate(i.windWave)
  out.rustle = (0.22 + 0.35 * wave + 0.75 * gust * (0.4 + 0.6 * wave)) * (1 - 0.35 * p.night) * nearGrass

  out.birds = weigh(p, BIRDS)
  out.birdsEvening = weigh(p, EVENING_SONG)
  out.insects = weigh(p, INSECTS)
  out.crickets = weigh(p, CRICKETS)
  out.cricketsNear = weigh(p, CRICKETS_NEAR)
  out.nightPad = weigh(p, NIGHT_PAD)
  out.owl = weigh(p, OWL)

  const run = smoothstep(2.4, 6, i.speed)
  out.steps = saturate(i.onFoot) * smoothstep(0.35, 1.6, i.speed) * (0.75 + 0.35 * run)
  return out
}

export function createMixTargets(): MixTargets {
  return {
    windBody: 0, windAir: 0, windAirFreq: 600, rustle: 0, birds: 0, birdsEvening: 0, insects: 0,
    crickets: 0, cricketsNear: 0, nightPad: 0, owl: 0, steps: 0,
  }
}

/** Perceptual volume curve for the master slider (0..1 → gain). */
export function volumeToGain(volume: number): number {
  const v = saturate(volume)
  return v * v * (0.6 + 0.4 * v)
}

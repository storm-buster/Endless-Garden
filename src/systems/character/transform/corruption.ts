import { TRANSITION, type WorldId } from '../../world/worldState'

/**
 * The character's dimensional transformation as a pure function of one timeline
 * position `tc` (seconds, 0 = celestial .. CORRUPT_DURATION = fallen).
 *
 * tc is derived from the world transition (worldState.from / t), so the character runs
 * the same 7.6 s choreography as the world, in both directions:
 *   entering the Inverted World   tc = t          (0 -> 7.6)
 *   returning to the garden       tc = 7.6 - t    (7.6 -> 0: the exact reverse, so the
 *                                 eyes go out during the hush, the armour shatters, the
 *                                 darkness recedes while the world blends back, and the
 *                                 sparkle / pendant return during the settle)
 *   reversal mid-transition       t runs backwards -> tc continuous
 *   startup.charForm (0..1)       tc = charForm * 7.6 (all stages pinned at once)
 *
 * Stages (forward):
 *   1 corruption begins  0.0-2.0   pendant flickers out, the eyes lose their sparkle,
 *                                  dark particles gather (FX)
 *   2 darkness spreads   1.4-4.4   uChSpread -1.2 -> 2.8 (sword tip, hand, arm, body),
 *                                  cracks, hair silver -> black (after the front passes the head)
 *   3 physical           3.4-6.0   grow, armour, dark energy, overall corruption
 *   4 awakening          5.6-7.6   crimson eyes ignite, transient pulse at 6.0 (awaken),
 *                                  ground wave (FX), crimson rim, settle
 */
export const CORRUPT_DURATION: number = TRANSITION.duration

export const CORRUPT_STAGES = {
  corruption: [0.0, 2.0],
  darkness: [1.4, 4.4],
  physical: [3.4, 6.0],
  awakening: [5.6, 7.6],
} as const

/** stage k (1..4) begins (forward) when tc rises above IN_AT[k-1] */
export const STAGE_IN_AT: readonly number[] = [0.001, CORRUPT_STAGES.darkness[0], CORRUPT_STAGES.physical[0], CORRUPT_STAGES.awakening[0]]
/** stage k (1..4) starts being undone (return) when tc falls below OUT_AT[k-1] (its forward end) */
export const STAGE_OUT_AT: readonly number[] = [CORRUPT_STAGES.corruption[1], CORRUPT_STAGES.darkness[1], CORRUPT_STAGES.physical[1], CORRUPT_DURATION - 0.001]
/** the awakening pulse peaks here ('awaken' event when crossed upward) */
export const AWAKEN_AT = 6.0

export const SPREAD_NONE = -1.2
export const SPREAD_ALL = 2.8
/** settled fallen pendant: a dim glow (the materials tint it crimson with uChCorrupt) */
export const FALLEN_PENDANT = 0.45
/** settled fallen eye sparkle */
export const FALLEN_SPARKLE = 0

export interface CorruptionValues {
  /** timeline position (s) */
  tc: number
  /** tc / duration (characterState.corrupt) */
  progress: number
  // ---- uniforms ----
  corrupt: number
  spread: number
  hair: number
  grow: number
  armor: number
  eyes: number
  sparkle: number
  cracks: number
  energy: number
  pendant: number
  pulse: number
  /** weight of the crimson moonlight rim (stage 4) */
  rim: number
  // ---- FX envelopes 0..1 ----
  /** stage 1: dark particles gathering round the character */
  gather: number
  /** stage 2: activity at the spreading front */
  front: number
  /** stage 3: dark energy surge (on top of the settled aura = energy) */
  surge: number
  /** stage 4: wave of dark particles across the ground */
  wave: number
}

/** settled crack glow in the fallen form (the peak during the spread is 1) */
export const FALLEN_CRACKS = 0.5

export function createCorruptionValues(): CorruptionValues {
  return {
    tc: 0,
    progress: 0,
    corrupt: 0,
    spread: SPREAD_NONE,
    hair: 0,
    grow: 0,
    armor: 0,
    eyes: 0,
    sparkle: 1,
    cracks: 0,
    energy: 0,
    pendant: 1,
    pulse: 0,
    rim: 0,
    gather: 0,
    front: 0,
    surge: 0,
    wave: 0,
  }
}

function clamp01(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function ss(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** 0 outside (a, b), smooth hump peaking at 1 in the middle */
function bump(a: number, b: number, x: number): number {
  if (x <= a || x >= b) return 0
  const s = Math.sin(((x - a) / (b - a)) * Math.PI)
  return s * s
}

/** irregular 0.1..1 flicker (pendant), deterministic in `time` */
export function flickerNoise(time: number): number {
  const a = Math.sin(time * 31.7) * Math.sin(time * 9.13 + 0.7)
  const b = Math.sin(time * 4.3 + 2.1)
  return clamp01(0.55 + 0.35 * a + 0.25 * b * b * Math.sign(b))
}

/**
 * Every transformation value at timeline position tc. `time` (seconds) only drives the
 * pendant flicker (stage 1 / re-ignition); settled states (tc = 0 or duration) do not
 * depend on it. tc = 0 returns exactly the initial characterUniforms values.
 */
export function evaluateCorruption(tc: number, time: number, out: CorruptionValues): CorruptionValues {
  const D = CORRUPT_DURATION
  const t = Math.min(D, Math.max(0, tc))
  out.tc = t
  out.progress = t / D

  // stage 1: the hush - the eyes lose their sparkle, the pendant flickers and dies
  out.sparkle = 1 - ss(0.3, 1.9, t) * (1 - FALLEN_SPARKLE)
  const flickAmp = 0.85 * bump(0.15, 2.7, t) + 0.55 * bump(5.6, 6.7, t)
  const flick = flickAmp > 0 ? flickAmp * flickerNoise(time) : 0
  const pendantBase = 1 - 0.94 * ss(0.4, 2.6, t) + (FALLEN_PENDANT - 0.06) * ss(5.75, 6.6, t)
  out.pendant = clamp01(pendantBase * (1 - flick))

  // stage 2: darkness spreads from the sword tip into the hand, up the arm, across the body
  out.spread = SPREAD_NONE + (SPREAD_ALL - SPREAD_NONE) * ss(1.4, 4.4, t)
  // the cracks flare while the corruption spreads, then calm to a restrained glow (Phase 3 QA:
  // a full-strength crack pattern over every surface read as too strong in the settled fallen form)
  out.cracks = ss(1.7, 4.6, t) * (1 - (1 - FALLEN_CRACKS) * ss(5.4, 7.4, t))
  // the front passes the head at spread ~1.3 (tc ~3.1): the hair darkens behind it
  out.hair = ss(2.9, 4.7, t)

  // stage 3: physical transformation
  out.grow = ss(3.4, 5.8, t)
  out.armor = ss(3.6, 6.0, t)
  out.energy = ss(3.4, 5.0, t)
  out.corrupt = ss(1.4, 6.4, t)

  // stage 4: awakening
  out.eyes = ss(5.65, 6.25, t)
  out.pulse = ss(5.8, AWAKEN_AT, t) * (1 - ss(AWAKEN_AT, 7.3, t))
  out.rim = ss(5.6, 7.2, t)

  // FX envelopes
  out.gather = bump(0.1, 2.9, t)
  out.front = bump(1.3, 4.7, t)
  out.surge = bump(3.2, 6.4, t)
  out.wave = bump(5.85, 7.0, t)
  return out
}

/** Timeline position of the character for a world state (settled garden 0, settled inverted D). */
export function worldCorruptionTime(from: WorldId, t: number): number {
  const D = CORRUPT_DURATION
  const tt = Math.min(D, Math.max(0, t))
  return from === 'inverted' ? D - tt : tt
}

/** number of stages entered (0..4) at tc */
export function stageLevelIn(tc: number): number {
  let n = 0
  for (const a of STAGE_IN_AT) if (tc > a) n++
  return n
}

/** number of stages not yet undone (0..4) at tc */
export function stageLevelOut(tc: number): number {
  let n = 0
  for (const a of STAGE_OUT_AT) if (tc >= a) n++
  return n
}

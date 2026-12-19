import { TRANSITION, type WorldState } from '../../../systems/world/worldState'

/**
 * Post-processing parameters of the Inverted World, derived every frame from `worldState`
 * (pure: no three.js, no allocation). PostProcessing copies them into the cinematic grade
 * (uInvGrade / uInvLens), the bloom and the light shafts.
 *
 * Garden contract: with blend = 0 and no transition running every amount is exactly 0 and
 * every gate exactly 1 / 0, so the garden renders through the untouched grade path.
 */
export interface InvertedPostParams {
  /** inverted look 0..1 (the global blend): selective saturation, tints, lift, grain */
  look: number
  /** stage 2: colour and warmth drain away before the wave arrives (blend takes over) */
  drain: number
  /** film grain amplitude (display space) */
  grain: number
  /** black lift 0..1 */
  lift: number
  /** chromatic aberration: radial uv offset scale (≈ uv offset at the frame corner) */
  aberration: number
  /** heat-haze amplitude (uv) */
  haze: number
  /** ripple ring radius (aspect-corrected screen units from the centre; corner ≈ 1.02) */
  rippleRadius: number
  /** ripple displacement amplitude (uv) */
  ripple: number
  /** bloom luminance threshold (scene-linear, before exposure) */
  bloomThreshold: number
  /** bloom intensity multiplier */
  bloomScale: number
  /** garden sun shafts gate 0..1 (fades away first during the eclipse) */
  sunShafts: number
  /** blood-moon shafts gate 0..1 (crimson beams once the new world arrives) */
  moonShafts: number
  /** extra vignette strength (added to env.vignette) */
  vignette: number
}

/** Tuning (display-space amounts unless noted). */
export const INVERTED_POST = {
  /** film grain amplitude at full blend; × reducedGrain with reduced effects */
  grain: 0.026,
  reducedGrain: 0.3,
  /** uv offset scale of the colour fringes at the frame corner at peak aberration (≈ 3 px at 720p) */
  aberration: 0.0055,
  /** heat-haze amplitude (uv) at full distortion (≈ 1 px) */
  haze: 0.0013,
  /** ripple: starts with the wave launch, crosses the frame in `rippleDuration` seconds */
  rippleStart: TRANSITION.waveStart - 0.05,
  rippleDuration: 1.6,
  rippleReach: 1.3,
  /** uv amplitude; peak displacement ≈ 0.43 × this (≈ 2.5 px at 720p) */
  ripple: 0.008,
  /** bloom threshold 0.95 (garden) → 0.95 + this (Inverted World): crimson lights never blow out */
  bloomThresholdRise: 0.3,
  /** bloom intensity × (1 - this × look) */
  bloomDamp: 0.12,
  /** + vignette at full blend (env.vignette already darkens the inverted frame) */
  vignette: 0.03,
} as const

const GARDEN_BLOOM_THRESHOLD = 0.95

export function createInvertedPostParams(): InvertedPostParams {
  return {
    look: 0,
    drain: 0,
    grain: 0,
    lift: 0,
    aberration: 0,
    haze: 0,
    rippleRadius: 0,
    ripple: 0,
    bloomThreshold: GARDEN_BLOOM_THRESHOLD,
    bloomScale: 1,
    sunShafts: 1,
    moonShafts: 0,
    vignette: 0,
  }
}

function sat(x: number): number {
  return x < 0 ? 0 : x > 1 ? 1 : x
}

function smoothstep(a: number, b: number, x: number): number {
  const t = sat((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

export type InvertedPostWorld = Pick<
  WorldState,
  'blend' | 'fracture' | 'distortion' | 'aberration' | 't' | 'transitioning' | 'reducedEffects'
>

/** Computes every inverted post parameter from the world state into `out`. */
export function computeInvertedPost(world: InvertedPostWorld, out: InvertedPostParams): InvertedPostParams {
  const P = INVERTED_POST
  const look = sat(world.blend)
  const fracture = sat(world.fracture)
  const reduced = world.reducedEffects

  out.look = look
  // stage 2 drains the colour BEFORE the wave arrives; as the blend rises the inverted
  // grade (already drained, crimsons protected) takes over
  out.drain = fracture * (1 - look)
  out.grain = look * P.grain * (reduced ? P.reducedGrain : 1)
  out.lift = look
  out.vignette = look * P.vignette

  // lens transients (worldState already zeroes them with reduced effects)
  out.aberration = reduced ? 0 : sat(world.aberration) * P.aberration
  out.haze = reduced ? 0 : sat(world.distortion) * P.haze
  const k = world.transitioning && !reduced ? (world.t - P.rippleStart) / P.rippleDuration : -1
  if (k > 0 && k < 1) {
    out.rippleRadius = k * P.rippleReach
    out.ripple = P.ripple * smoothstep(0, 0.12, k) * (1 - smoothstep(0.5, 1, k))
  } else {
    out.rippleRadius = 0
    out.ripple = 0
  }

  // bloom: raise the threshold a little so the blood moon, embers and veins stay crisp
  out.bloomThreshold = GARDEN_BLOOM_THRESHOLD + P.bloomThresholdRise * look
  out.bloomScale = 1 - P.bloomDamp * look

  // shafts: the garden sun's fade away first (eclipse), the blood moon's arrive with the new world
  out.sunShafts = (1 - smoothstep(0, 0.35, look)) * (1 - smoothstep(0, 0.5, fracture))
  out.moonShafts = smoothstep(0.55, 0.95, look)
  return out
}

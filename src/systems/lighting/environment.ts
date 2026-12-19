import { Color, Vector3 } from 'three'
import { ENV_KEYFRAMES, type EnvKeyframe } from './keyframes'
import { INV_KEYFRAMES } from './invertedKeyframes'
import { MonotoneTrack } from '../../utils/monotoneSpline'
import {
  moonDirection,
  sunDirection,
  elevationOf,
  lowerTowardHorizon,
  slerpDirection,
} from '../time/celestial'
import { DEG2RAD, lerp, saturate, smoothstep, wrapHour } from '../../utils/math'
import { luminance, srgb } from '../../utils/color'
import {
  BLOOD_MOON_LIGHT_COLOR,
  BLOOD_MOON_LIGHT_INTENSITY,
  bloodMoonDirection,
  bloodMoonPeriodVisibility,
  bloodMoonReveal,
  bloodMoonRevealLight,
  bloodMoonVisibility,
} from '../world/bloodMoon'

/**
 * The continuous environment state derived from the time of day. One mutable
 * singleton (`environmentState`) is updated every frame by the EnvironmentController
 * and read by lights, shaders (through `sharedUniforms`), post-processing, audio and UI.
 *
 * Two worlds: the garden track (keyframes.ts) and the Inverted World track
 * (invertedKeyframes.ts) are blended by the world blend (see EnvironmentWorldInput).
 * With blend 0 and no fracture the result is exactly the garden's (bit-identical).
 */
export interface DayPhases {
  night: number
  dawn: number
  morning: number
  afternoon: number
  golden: number
  sunset: number
  twilight: number
}

export interface EnvironmentState {
  hour: number
  sunDirection: Vector3
  moonDirection: Vector3
  /** radians */
  sunElevation: number
  moonElevation: number
  /** 0 = deep night, 1 = full day (smooth, from sun elevation) */
  dayFactor: number

  skyZenith: Color
  skyHorizon: Color
  skyHorizonSun: Color
  /** aureole colour multiplied by its strength */
  sunGlow: Color
  moonGlow: Color
  skyGround: Color
  horizonSharpness: number

  sunColor: Color
  sunIntensity: number
  moonColor: Color
  moonIntensity: number
  /** the light that casts shadows: the sun by day, the moon by night */
  keyLightDirection: Vector3
  keyLightColor: Color
  keyLightIntensity: number
  keyIsSun: boolean

  ambientSky: Color
  ambientGround: Color
  ambientIntensity: number

  fogDensity: number
  fogHeightFalloff: number
  mist: number
  mistColor: Color

  cloudCoverage: number
  cloudLit: Color
  cloudShadow: Color

  starVisibility: number
  fireflyActivity: number
  translucency: number
  dew: number
  golden: number

  exposure: number
  bloomIntensity: number
  saturation: number
  contrast: number
  /** white-balance shift: negative = cool/blue, positive = warm */
  warmth: number
  vignette: number

  /** 0 = bright sky (light UI) .. 1 = dark sky (dark UI) */
  uiDarkness: number
  phases: DayPhases

  // --- the Inverted World (all 0 / garden values while the world blend is 0) ---
  /** world blend this state was computed with: 0 garden .. 1 inverted */
  worldBlend: number
  /** share of the key light coming from the sun, 0..1 (continuous; 1 or 0 in the garden) */
  keySunShare: number
  /** unit vector toward the blood moon (always computed) */
  bloodMoonDirection: Vector3
  /** uBloodMoon.x / .z / .w — see systems/world/bloodMoon.ts */
  bloodMoonVisibility: number
  bloodMoonReveal: number
  bloodMoonPulse: number
  /** crimson light colour × intensity (linear): the blood moon's share of the key light */
  bloodMoonLight: Color
  /** lightning flash applied to the sky light this frame, 0..1 */
  lightning: number
}

/**
 * The dimension inputs of computeEnvironment (from worldState + lightning + events).
 * All zero = the garden.
 */
export interface EnvironmentWorldInput {
  /** global world blend 0 garden .. 1 inverted (worldState.blend) */
  blend: number
  /** stage-2 fracture envelope 0..1 (worldState.fracture): the light weakens, shadows stretch */
  fracture: number
  /** current lightning flash 0..1 (systems/world/lightning.ts) */
  lightning: number
  /** blood-moon brightening 0..1 (crimson-pulse event: worldUniforms.uInvGaze.w) */
  moonSurge: number
  /** slow breathing of the blood moon 0..1 (bloodMoonBreath) */
  moonBreath: number
}

export function createWorldInput(): EnvironmentWorldInput {
  return { blend: 0, fracture: 0, lightning: 0, moonSurge: 0, moonBreath: 0 }
}

// --- keyframe track -------------------------------------------------------------

const COLOR_FIELDS = [
  'zenith',
  'horizon',
  'horizonSun',
  'sunGlow',
  'ground',
  'sun',
  'ambSky',
  'ambGround',
  'mistCol',
  'cloudLit',
  'cloudShadow',
] as const satisfies readonly (keyof EnvKeyframe)[]

const SCALAR_FIELDS = [
  'glow',
  'sharp',
  'sunI',
  'moonI',
  'ambI',
  'fog',
  'fogFall',
  'mist',
  'cover',
  'stars',
  'flies',
  'trans',
  'dew',
  'golden',
  'exposure',
  'bloom',
  'sat',
  'contrast',
  'warmth',
  'vignette',
] as const satisfies readonly (keyof EnvKeyframe)[]

type ColorField = (typeof COLOR_FIELDS)[number]
type ScalarField = (typeof SCALAR_FIELDS)[number]

function rowOf(k: EnvKeyframe): number[] {
  const row: number[] = []
  for (const f of COLOR_FIELDS) {
    const c = srgb(k[f])
    row.push(c.r, c.g, c.b)
  }
  for (const f of SCALAR_FIELDS) row.push(k[f])
  return row
}

function buildTrack(frames: readonly EnvKeyframe[]): MonotoneTrack {
  const keys = [...frames].sort((a, b) => a.h - b.h)
  const first = keys[0]
  const last = keys[keys.length - 1]
  const knots = [last.h - 24, ...keys.map((k) => k.h), first.h + 24]
  const rows = [rowOf(last), ...keys.map(rowOf), rowOf(first)]
  return new MonotoneTrack(knots, rows)
}

const track = buildTrack(ENV_KEYFRAMES)
const sample = new Float64Array(track.channels)
/** the Inverted World's track, evaluated only while the world blend is above 0 */
const invTrack = buildTrack(INV_KEYFRAMES)
const invSample = new Float64Array(invTrack.channels)

const colorIndex = (f: ColorField) => COLOR_FIELDS.indexOf(f) * 3
const scalarIndex = (f: ScalarField) => COLOR_FIELDS.length * 3 + SCALAR_FIELDS.indexOf(f)

function readColor(f: ColorField, out: Color, src: Float64Array = sample): Color {
  const i = colorIndex(f)
  return out.setRGB(Math.max(0, src[i]), Math.max(0, src[i + 1]), Math.max(0, src[i + 2]))
}

function readScalar(f: ScalarField, src: Float64Array = sample): number {
  return src[scalarIndex(f)]
}

// --- state ----------------------------------------------------------------------

const MOON_LIGHT_COLOR = srgb('#a9c1ff')
const MOON_LIGHT_INTENSITY = 0.55
const MOON_GLOW_COLOR = srgb('#7f95c8')
/** scales the keyframed haze height falloff to the terrain relief (see computeEnvironment) */
const FOG_RELIEF = 0.6

export function createEnvironmentState(): EnvironmentState {
  return {
    hour: 12,
    sunDirection: new Vector3(0, 1, 0),
    moonDirection: new Vector3(0, -1, 0),
    sunElevation: 0,
    moonElevation: 0,
    dayFactor: 1,
    skyZenith: new Color(),
    skyHorizon: new Color(),
    skyHorizonSun: new Color(),
    sunGlow: new Color(),
    moonGlow: new Color(),
    skyGround: new Color(),
    horizonSharpness: 3,
    sunColor: new Color(),
    sunIntensity: 0,
    moonColor: MOON_LIGHT_COLOR.clone(),
    moonIntensity: 0,
    keyLightDirection: new Vector3(0, 1, 0),
    keyLightColor: new Color(),
    keyLightIntensity: 0,
    keyIsSun: true,
    ambientSky: new Color(),
    ambientGround: new Color(),
    ambientIntensity: 1,
    fogDensity: 0.001,
    fogHeightFalloff: 0.04,
    mist: 0,
    mistColor: new Color(),
    cloudCoverage: 0.4,
    cloudLit: new Color(),
    cloudShadow: new Color(),
    starVisibility: 0,
    fireflyActivity: 0,
    translucency: 0.4,
    dew: 0,
    golden: 0,
    exposure: 1,
    bloomIntensity: 0.3,
    saturation: 1,
    contrast: 1,
    warmth: 0,
    vignette: 0.2,
    uiDarkness: 0,
    phases: { night: 0, dawn: 0, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0 },
    worldBlend: 0,
    keySunShare: 1,
    bloodMoonDirection: new Vector3(-0.9, 0.25, -0.35).normalize(),
    bloodMoonVisibility: 0,
    bloodMoonReveal: 0,
    bloodMoonPulse: 0,
    bloodMoonLight: new Color(0, 0, 0),
    lightning: 0,
  }
}

/** Smooth trapezoid window on the 24 h circle: 1 inside [a, b], ramps of width r. */
function window24(h: number, a: number, b: number, r: number): number {
  const w = (x: number) => smoothstep(a - r, a + r, x) * (1 - smoothstep(b - r, b + r, x))
  return Math.max(w(h), w(h + 24), w(h - 24))
}

function computePhases(h: number, out: DayPhases): void {
  const r = 0.35
  out.dawn = window24(h, 5.0, 7.0, r)
  out.morning = window24(h, 7.0, 11.0, r)
  out.afternoon = window24(h, 11.0, 16.0, r)
  out.golden = window24(h, 16.0, 18.0, r)
  out.sunset = window24(h, 18.0, 19.5, r)
  out.twilight = window24(h, 19.5, 21.0, r)
  out.night = window24(h, 21.0, 29.0, r)
  const sum =
    out.dawn + out.morning + out.afternoon + out.golden + out.sunset + out.twilight + out.night || 1
  out.dawn /= sum
  out.morning /= sum
  out.afternoon /= sum
  out.golden /= sum
  out.sunset /= sum
  out.twilight /= sum
  out.night /= sum
}

/**
 * Computes every environment parameter for the given hour into `out`.
 *
 * `world` (optional) blends in the Inverted World and the transition (fracture, lightning,
 * blood-moon pulse). Without it, or with every amount 0, the garden path runs alone and
 * its output is bit-identical to the garden-only environment.
 */
export function computeEnvironment(
  hourIn: number,
  out: EnvironmentState,
  world?: EnvironmentWorldInput,
): EnvironmentState {
  const hour = wrapHour(hourIn)
  out.hour = hour
  track.evaluate(hour, sample)

  sunDirection(hour, out.sunDirection)
  moonDirection(hour, out.moonDirection)
  out.sunElevation = elevationOf(out.sunDirection)
  out.moonElevation = elevationOf(out.moonDirection)
  out.dayFactor = smoothstep(-0.2, 0.15, out.sunDirection.y)

  readColor('zenith', out.skyZenith)
  readColor('horizon', out.skyHorizon)
  readColor('horizonSun', out.skyHorizonSun)
  readColor('sunGlow', out.sunGlow).multiplyScalar(Math.max(0, readScalar('glow')))
  readColor('ground', out.skyGround)
  out.horizonSharpness = Math.max(1, readScalar('sharp'))

  // sunlight — guaranteed to vanish once the sun is ~3° below the horizon
  readColor('sun', out.sunColor)
  out.sunIntensity = Math.max(0, readScalar('sunI')) * smoothstep(-0.055, 0.0, out.sunDirection.y)

  // moonlight — scaled by how high the moon is
  const moonUp = smoothstep(-0.03, 0.22, out.moonDirection.y)
  out.moonIntensity = MOON_LIGHT_INTENSITY * saturate(readScalar('moonI')) * moonUp
  out.moonColor.copy(MOON_LIGHT_COLOR)
  out.moonGlow.copy(MOON_GLOW_COLOR).multiplyScalar(0.06 * moonUp * saturate(readScalar('moonI')))

  // key light: whichever body is brighter. They cross while both are ~0 (dusk/dawn).
  out.keyIsSun = out.sunIntensity >= out.moonIntensity
  if (out.keyIsSun) {
    out.keyLightDirection.copy(out.sunDirection)
    out.keyLightIntensity = out.sunIntensity
    out.keyLightColor.copy(out.sunColor)
  } else {
    out.keyLightDirection.copy(out.moonDirection)
    out.keyLightIntensity = out.moonIntensity
    out.keyLightColor.copy(out.moonColor)
  }
  // never light from below the horizon (keeps shadows sane in the crossover)
  if (out.keyLightDirection.y < 0.02) {
    out.keyLightDirection.y = 0.02
    out.keyLightDirection.normalize()
  }

  readColor('ambSky', out.ambientSky)
  readColor('ambGround', out.ambientGround)
  out.ambientIntensity = Math.max(0, readScalar('ambI'))

  out.fogDensity = Math.max(0, readScalar('fog'))
  // the keyframes were tuned on gentler relief; the rolling hills (±40 m) would fill
  // every valley with an opaque haze lake, so the height falloff is relaxed
  out.fogHeightFalloff = Math.max(0.001, readScalar('fogFall')) * FOG_RELIEF
  out.mist = saturate(readScalar('mist'))
  readColor('mistCol', out.mistColor)

  out.cloudCoverage = saturate(readScalar('cover'))
  readColor('cloudLit', out.cloudLit)
  readColor('cloudShadow', out.cloudShadow)

  out.starVisibility = saturate(readScalar('stars'))
  out.fireflyActivity = saturate(readScalar('flies'))
  out.translucency = Math.max(0, readScalar('trans'))
  out.dew = saturate(readScalar('dew'))
  out.golden = saturate(readScalar('golden'))

  out.exposure = Math.max(0.05, readScalar('exposure'))
  out.bloomIntensity = Math.max(0, readScalar('bloom'))
  out.saturation = Math.max(0, readScalar('sat'))
  out.contrast = Math.max(0.5, readScalar('contrast'))
  out.warmth = readScalar('warmth')
  out.vignette = saturate(readScalar('vignette'))

  const skyLum = luminance(out.skyHorizon) * 0.6 + luminance(out.skyZenith) * 0.4
  out.uiDarkness = 1 - smoothstep(0.04, 0.3, skyLum)
  computePhases(hour, out.phases)

  // the Inverted World's fields at their garden values
  bloodMoonDirection(hour, out.bloodMoonDirection)
  out.worldBlend = 0
  out.keySunShare = out.keyIsSun ? 1 : 0
  out.bloodMoonVisibility = 0
  out.bloodMoonReveal = 0
  out.bloodMoonPulse = 0
  out.bloodMoonLight.setRGB(0, 0, 0)
  out.lightning = 0
  if (world && (world.blend > 0 || world.fracture > 0)) applyWorld(hour, out, world)
  return out
}

// --- the Inverted World ---------------------------------------------------------

/** The garden's sun and moon darken first (gone by blend 0.45) … */
export function gardenLightWeight(blend: number): number {
  return 1 - smoothstep(0, 0.45, blend)
}

/** … then the other world's cold sun comes in (the blood moon follows its reveal). */
export function invertedSunWeight(blend: number): number {
  return smoothstep(0.3, 0.9, blend)
}

/** How far the key light has turned from the garden's body to the Inverted World's. */
function keyTurn(blend: number): number {
  return smoothstep(0.06, 0.7, blend)
}

/** stage 2 stretches the shadows: the key light sinks toward (never below) this elevation */
const FRACTURE_MIN_ELEVATION = 2 * DEG2RAD
/** cold blue-white lightning; brightening of the hemisphere sky colour / the sky gradient at flash 1 */
const LIGHTNING_COLOR = srgb('#c4ccff')
const LIGHTNING_AMBIENT = 0.5
const LIGHTNING_SKY = 0.045

const _inv = new Color()
const _keyRadiance = new Color()
const _gardenKeyDir = new Vector3()
const _invKeyDir = new Vector3()
const _sunKeyDir = new Vector3()

function mixColor(f: ColorField, target: Color, b: number): void {
  target.lerp(readColor(f, _inv, invSample), b)
}

function inv(f: ScalarField): number {
  return readScalar(f, invSample)
}

function addScaled(target: Color, c: Color, k: number): void {
  target.r += c.r * k
  target.g += c.g * k
  target.b += c.b * k
}

/** Blends the Inverted World track into the garden state and applies the transition. */
function applyWorld(hour: number, out: EnvironmentState, w: EnvironmentWorldInput): void {
  const b = saturate(w.blend)
  const f = saturate(w.fracture)
  out.worldBlend = b

  if (b > 0) {
    invTrack.evaluate(hour, invSample)
    const gw = gardenLightWeight(b)
    const sw = invertedSunWeight(b)

    // the garden's key light, fading
    _gardenKeyDir.copy(out.keyLightDirection)
    const gardenKey = out.keyLightIntensity * gw
    const gardenSunKey = out.keyIsSun ? gardenKey : 0
    _keyRadiance.copy(out.keyLightColor).multiplyScalar(gardenKey)

    // sky
    mixColor('zenith', out.skyZenith, b)
    mixColor('horizon', out.skyHorizon, b)
    mixColor('horizonSun', out.skyHorizonSun, b)
    readColor('sunGlow', _inv, invSample).multiplyScalar(Math.max(0, inv('glow')))
    out.sunGlow.lerp(_inv, b)
    mixColor('ground', out.skyGround, b)
    out.horizonSharpness = lerp(out.horizonSharpness, Math.max(1, inv('sharp')), b)

    // the weak, cold sun of the Inverted World (crimson at sunset)
    const invSunSettled = Math.max(0, inv('sunI')) * smoothstep(-0.055, 0.0, out.sunDirection.y)
    const invSun = invSunSettled * sw
    readColor('sun', _inv, invSample)
    out.sunColor.lerp(_inv, b)
    out.sunIntensity = out.sunIntensity * gw + invSun
    addScaled(_keyRadiance, _inv, invSun)

    // the garden moon fades away with the garden
    out.moonIntensity *= gw
    out.moonGlow.multiplyScalar(gw)

    // the blood moon: eclipsed disc → crimson ring → crimson light
    const reveal = bloodMoonReveal(b)
    const surge = saturate(w.moonSurge) * b
    const breath = saturate(w.moonBreath)
    out.bloodMoonVisibility = bloodMoonVisibility(b) * bloodMoonPeriodVisibility(hour)
    out.bloodMoonReveal = reveal
    out.bloodMoonPulse = saturate(0.2 * breath + 0.8 * surge) * out.bloodMoonVisibility
    const moonSettled = BLOOD_MOON_LIGHT_INTENSITY * saturate(inv('moonI')) * (1 + 0.6 * surge + 0.06 * (breath - 0.5))
    const moonKey = moonSettled * bloodMoonRevealLight(reveal)
    out.bloodMoonLight.copy(BLOOD_MOON_LIGHT_COLOR).multiplyScalar(moonKey)
    _keyRadiance.add(out.bloodMoonLight)

    // key light: a single body. In the Inverted World its direction glides between the
    // blood moon and the sun by their settled intensities (a function of the hour only, so
    // it never swings with the transition); the transition then turns the garden's key
    // toward it while the garden's light fades
    _sunKeyDir.copy(out.sunDirection)
    if (_sunKeyDir.y < 0.02) {
      _sunKeyDir.y = 0.02
      _sunKeyDir.normalize()
    }
    slerpDirection(out.bloodMoonDirection, _sunKeyDir, invSunSettled / (invSunSettled + moonSettled + 1e-3), _invKeyDir)
    if (f > 0) {
      // the fracture stretches the shadows of both bodies before the key turns (keeps the
      // turn uniform: lowering after the slerp would squash it into a fast sweep)
      lowerTowardHorizon(_gardenKeyDir, 0.75 * f, FRACTURE_MIN_ELEVATION)
      lowerTowardHorizon(_invKeyDir, 0.75 * f, FRACTURE_MIN_ELEVATION)
    }
    slerpDirection(_gardenKeyDir, _invKeyDir, keyTurn(b), out.keyLightDirection)
    const total = gardenKey + invSun + moonKey
    out.keyLightIntensity = total
    if (total > 1e-6) {
      out.keyLightColor.setRGB(_keyRadiance.r / total, _keyRadiance.g / total, _keyRadiance.b / total)
      out.keySunShare = (gardenSunKey + invSun) / total
    }
    out.keyIsSun = out.keySunShare >= 0.5

    // ambient: cold silver sky light
    mixColor('ambSky', out.ambientSky, b)
    mixColor('ambGround', out.ambientGround, b)
    out.ambientIntensity = lerp(out.ambientIntensity, Math.max(0, inv('ambI')), b)

    // fog and low-lying mist
    out.fogDensity = lerp(out.fogDensity, Math.max(0, inv('fog')), b)
    out.fogHeightFalloff = lerp(out.fogHeightFalloff, Math.max(0.001, inv('fogFall')) * FOG_RELIEF, b)
    out.mist = lerp(out.mist, saturate(inv('mist')), b)
    mixColor('mistCol', out.mistColor, b)

    // clouds
    out.cloudCoverage = lerp(out.cloudCoverage, saturate(inv('cover')), b)
    mixColor('cloudLit', out.cloudLit, b)
    mixColor('cloudShadow', out.cloudShadow, b)

    // phenomena
    out.starVisibility = lerp(out.starVisibility, saturate(inv('stars')), b)
    out.fireflyActivity = lerp(out.fireflyActivity, saturate(inv('flies')), b)
    out.translucency = lerp(out.translucency, Math.max(0, inv('trans')), b)
    out.dew = lerp(out.dew, saturate(inv('dew')), b)
    out.golden = lerp(out.golden, saturate(inv('golden')), b)

    // grading (applied by the post-processing)
    out.exposure = lerp(out.exposure, Math.max(0.05, inv('exposure')), b)
    out.bloomIntensity = lerp(out.bloomIntensity, Math.max(0, inv('bloom')), b)
    out.saturation = lerp(out.saturation, Math.max(0, inv('sat')), b)
    out.contrast = lerp(out.contrast, Math.max(0.5, inv('contrast')), b)
    out.warmth = lerp(out.warmth, inv('warmth'), b)
    out.vignette = lerp(out.vignette, saturate(inv('vignette')), b)

    // the interface follows the sky, before any lightning (the UI never flickers)
    const skyLum = luminance(out.skyHorizon) * 0.6 + luminance(out.skyZenith) * 0.4
    out.uiDarkness = 1 - smoothstep(0.04, 0.3, skyLum)

    // lightning: a brief, cold brightening of the sky light (the flash itself is drawn
    // inside the clouds by the sky, from uInvLightning)
    const flash = saturate(w.lightning) * b
    out.lightning = flash
    if (flash > 0) {
      addScaled(out.ambientSky, LIGHTNING_COLOR, flash * LIGHTNING_AMBIENT)
      addScaled(out.skyZenith, LIGHTNING_COLOR, flash * LIGHTNING_SKY)
      addScaled(out.skyHorizon, LIGHTNING_COLOR, flash * LIGHTNING_SKY)
    }
  }

  // stage 2, the fracture: the light weakens unnaturally, warmth and colour drain and the
  // shadows stretch across the land as the key light sinks toward the horizon
  if (f > 0) {
    out.keyLightIntensity *= 1 - 0.6 * f
    out.sunIntensity *= 1 - 0.6 * f
    out.warmth = lerp(out.warmth, Math.min(out.warmth, -0.15), 0.75 * f)
    out.golden *= 1 - 0.75 * f
    out.saturation *= 1 - 0.25 * f
    if (b <= 0) lowerTowardHorizon(out.keyLightDirection, 0.75 * f, FRACTURE_MIN_ELEVATION)
  }

  // never light from below the horizon
  if (out.keyLightDirection.y < 0.02) {
    out.keyLightDirection.y = 0.02
    out.keyLightDirection.normalize()
  }
}

/** The live, per-frame environment. Read-only for everyone except EnvironmentController. */
export const environmentState: EnvironmentState = computeEnvironment(17.4, createEnvironmentState())

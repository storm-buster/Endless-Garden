import { Color, Vector3 } from 'three'
import { ENV_KEYFRAMES, type EnvKeyframe } from './keyframes'
import { MonotoneTrack } from '../../utils/monotoneSpline'
import { moonDirection, sunDirection, elevationOf } from '../time/celestial'
import { saturate, smoothstep, wrapHour } from '../../utils/math'
import { luminance, srgb } from '../../utils/color'

/**
 * The continuous environment state derived from the time of day. One mutable
 * singleton (`environmentState`) is updated every frame by the EnvironmentController
 * and read by lights, shaders (through `sharedUniforms`), post-processing, audio and UI.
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

function buildTrack(): MonotoneTrack {
  const keys = [...ENV_KEYFRAMES].sort((a, b) => a.h - b.h)
  const first = keys[0]
  const last = keys[keys.length - 1]
  const knots = [last.h - 24, ...keys.map((k) => k.h), first.h + 24]
  const rows = [rowOf(last), ...keys.map(rowOf), rowOf(first)]
  return new MonotoneTrack(knots, rows)
}

const track = buildTrack()
const sample = new Float64Array(track.channels)

const colorIndex = (f: ColorField) => COLOR_FIELDS.indexOf(f) * 3
const scalarIndex = (f: ScalarField) => COLOR_FIELDS.length * 3 + SCALAR_FIELDS.indexOf(f)

function readColor(f: ColorField, out: Color): Color {
  const i = colorIndex(f)
  return out.setRGB(Math.max(0, sample[i]), Math.max(0, sample[i + 1]), Math.max(0, sample[i + 2]))
}

function readScalar(f: ScalarField): number {
  return sample[scalarIndex(f)]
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

/** Computes every environment parameter for the given hour into `out`. */
export function computeEnvironment(hourIn: number, out: EnvironmentState): EnvironmentState {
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
  return out
}

/** The live, per-frame environment. Read-only for everyone except EnvironmentController. */
export const environmentState: EnvironmentState = computeEnvironment(17.4, createEnvironmentState())

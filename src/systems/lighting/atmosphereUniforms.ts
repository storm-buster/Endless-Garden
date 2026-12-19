import { Color, DataTexture, Matrix3, RepeatWrapping, Vector2, Vector3, Vector4, type IUniform, type Texture } from 'three'
import type { EnvironmentState } from './environment'
import { windState } from '../wind/windState'
import { cameraState } from '../camera/cameraState'
import { worldState } from '../world/worldState'
import { worldUniforms } from '../world/worldUniforms'
import { SOLAR_NOON } from '../time/celestial'
import { DEG2RAD, lerp, saturate, smoothstep } from '../../utils/math'
import { luminance, srgb } from '../../utils/color'

/**
 * EXTENSION POINT — owned by the Atmosphere workstream.
 *
 * Extra *global* uniforms used by atmosphere.glsl and the sky dome (bound into every
 * garden material together with the core shared uniforms). GLSL declarations:
 * src/shaders/atmosphere/atmosphereUniforms.glsl. All entries exist from module load;
 * only their `.value`s change.
 */

/**
 * Cloud layer geometry in metres. Mirrored by the `EG_CLOUD_*` / `EG_CIRRUS_*` defines in
 * src/shaders/common/atmosphere.glsl (a unit test keeps both in sync).
 */
export const CLOUD_LAYER = {
  /** cumulus base and top altitude */
  bottom: 1500,
  top: 2700,
  /** world size of one tile of the cloud-shape noise */
  basePeriod: 16000,
  /** world size of one tile of the puff detail noise */
  detailPeriod: 3700,
  /** altitude of the cirrus veil */
  cirrusHeight: 7800,
  /** world size of one cirrus tile along / across its streaks */
  cirrusPeriodAlong: 30000,
  cirrusPeriodAcross: 7500,
} as const

/** Altitude where the cloud columns are densest (m) — EG_CLOUD_CORE in atmosphere.glsl. */
const CLOUD_CORE = 1820

/** Angular radii (radians). The sun and moon are drawn ~1.5–3× their true size. */
export const SUN_RADIUS_HIGH = 0.0072
export const SUN_RADIUS_LOW = 0.0155
export const MOON_RADIUS = 0.0145

/** Latitude of the meadow (matches the celestial model). */
const LATITUDE = 45 * DEG2RAD
/** Right ascension of the sun in the star frame (late spring); fixes where the stars sit. */
const SUN_RIGHT_ASCENSION = 60 * DEG2RAD

function createPlaceholderMap(): DataTexture {
  // r = 0 → no clouds anywhere (cloud shadows and sun-shaft occlusion become no-ops)
  const t = new DataTexture(new Uint8Array([0, 0, 128, 128]), 1, 1)
  t.wrapS = RepeatWrapping
  t.wrapT = RepeatWrapping
  t.needsUpdate = true
  return t
}

const placeholderMap = createPlaceholderMap()

export const atmosphereUniforms = {
  uCloudMap: { value: placeholderMap as Texture },
  uCloudOffset: { value: new Vector4() },
  uCirrusOffset: { value: new Vector2() },
  uCloudOrigin: { value: new Vector3() },
  uCloudLightDir: { value: new Vector3(0, 1, 0) },
  uCloudParams: { value: new Vector4(1, 1, 0, 0.5) },
  uCloudSilver: { value: new Color() },
  uCloudLitHDR: { value: new Color(1, 1, 1) },
  uCloudAmbient: { value: new Color(0.5, 0.55, 0.65) },
  uCloudGlow: { value: new Vector4() },
  uCirrusColor: { value: new Color() },
  uSunDisc: { value: new Vector4(0, 0, 0, SUN_RADIUS_HIGH) },
  uMoonDisc: { value: new Vector4(0, 0, 0, MOON_RADIUS) },
  uStarRotation: { value: new Matrix3() },
  uTwilight: { value: new Vector4() },
  uTwilightHeight: { value: 0.02 },
  // Inverted World sky (all zero in the garden)
  uSkyVortex: { value: new Vector4(0, 0, 1, 0) },
  uSkyInv: { value: new Vector4() },
  uSkyHorizonGlow: { value: new Vector4() },
} satisfies Record<string, IUniform>

/** True while the sky dome's generated cloud map is bound (clouds exist). */
let cloudsActive = false

/** Binds the generated cloud noise (or restores the cloud-free placeholder with `null`). */
export function setCloudMap(texture: Texture | null): void {
  atmosphereUniforms.uCloudMap.value = texture ?? placeholderMap
  cloudsActive = texture !== null
}

// --- per-frame state ------------------------------------------------------------

const drift = {
  /** smoothed upper-air wind heading (unit xz) */
  dir: new Vector2(windState.direction.x, windState.direction.y),
  base: new Vector2(),
  detail: new Vector2(),
  cirrus: new Vector2(),
}

/** Cirrus streak frame (fixed, jet-stream aligned): along = streak direction. */
const CIRRUS_ALONG = new Vector2(0.83, -0.56).normalize()

const BELT_COLOR = srgb('#f4a6ba')
const MOON_HIGH_COLOR = srgb('#f1f3ff')
const MOON_LOW_COLOR = srgb('#ffcf9e')
const MOON_SILVER = srgb('#b9c9ff')
const _c = new Color()
const _c2 = new Color()

function wrap(v: number, period: number): number {
  return v - Math.floor(v / period) * period
}

/**
 * Sidereal rotation: maps a world direction into the fixed star (equatorial) frame,
 * using the same axis and rate as the sun and moon paths in systems/time/celestial.ts.
 */
export function starRotation(hour: number, out: Matrix3): Matrix3 {
  const lst = (hour - SOLAR_NOON) * 15 * DEG2RAD + SUN_RIGHT_ASCENSION
  const cl = Math.cos(LATITUDE)
  const sl = Math.sin(LATITUDE)
  const c = Math.cos(lst)
  const s = Math.sin(lst)
  // world → hour-angle frame (h) → rotate by local sidereal time about the pole
  return out.set(-s, c * cl, c * sl, c, s * cl, s * sl, 0, sl, -cl)
}

/**
 * Milky Way orientation in the star frame, chosen so that around midnight the band
 * arches from the north-east horizon high across the sky to the south-west, with the
 * bright galactic centre low in the south-south-west.
 */
const GALAXY_REFERENCE_HOUR = 23.5
const _galaxyRot = starRotation(GALAXY_REFERENCE_HOUR, new Matrix3())
const _poleWorld = new Vector3(-0.62, 0.42, -0.66).normalize()
const _centerWorld = new Vector3(-0.35, 0.22, 0.9)
_centerWorld.addScaledVector(_poleWorld, -_centerWorld.dot(_poleWorld)).normalize()
export const GALAXY_POLE = _poleWorld.clone().applyMatrix3(_galaxyRot).normalize()
export const GALAXY_CENTER = _centerWorld.clone().applyMatrix3(_galaxyRot).normalize()

/** Sun disc radiance + radius for a given sun elevation (sin) and sky colour. */
function updateSunDisc(env: EnvironmentState): void {
  const sunY = env.sunDirection.y
  const high = smoothstep(0.0, 0.5, sunY)
  // the low sun looks large (and is squashed by refraction in the shader)
  const radius = lerp(SUN_RADIUS_LOW, SUN_RADIUS_HIGH, smoothstep(0.0, 0.3, sunY))
  // air mass dims and reddens the low sun so its colour survives tone mapping;
  // HDR high up so bloom gives a gentle glow
  const radiance = lerp(2.6, 34, high * high) * smoothstep(-0.04, -0.01, sunY)
  const c = env.sunColor
  const m = Math.max(c.r, c.g, c.b, 1e-4)
  atmosphereUniforms.uSunDisc.value.set((c.r / m) * radiance, (c.g / m) * radiance, (c.b / m) * radiance, radius)
}

function updateMoonDisc(env: EnvironmentState): void {
  const moonY = env.moonDirection.y
  const lift = smoothstep(0.0, 0.32, moonY)
  _c.copy(MOON_LOW_COLOR).lerp(MOON_HIGH_COLOR, lift)
  // kept below the tone-mapper's shoulder so the maria stay visible; a pale ghost by day
  const radiance = lerp(0.3, 1.25, 1 - env.dayFactor) * lerp(0.5, 1, lift) * smoothstep(-0.03, -0.004, moonY)
  atmosphereUniforms.uMoonDisc.value.set(_c.r * radiance, _c.g * radiance, _c.b * radiance, MOON_RADIUS)
}

function updateTwilight(env: EnvironmentState): void {
  const sunY = env.sunDirection.y
  // anti-twilight arch: builds before sunset, peaks with the sun just below the horizon
  const s = smoothstep(0.09, 0.0, sunY) * smoothstep(-0.17, -0.06, sunY)
  const skyLum = luminance(env.skyHorizon) * 0.7 + luminance(env.skyZenith) * 0.3
  const belt = s * Math.min(0.5, skyLum * 1.35)
  const u = atmosphereUniforms
  u.uTwilight.value.set(BELT_COLOR.r * belt, BELT_COLOR.g * belt, BELT_COLOR.b * belt, s * 0.55)
  // the Earth's shadow rises as the sun sinks
  u.uTwilightHeight.value = Math.min(0.2, Math.max(0.012, -sunY * 1.1 + 0.014))
}

function updateCloudLighting(env: EnvironmentState): void {
  const u = atmosphereUniforms
  const sunY = env.sunDirection.y
  const moonUp = smoothstep(-0.03, 0.2, env.moonDirection.y)
  const night = 1 - env.dayFactor
  // The clouds are lit by the sun until it is ~8° down, then by the moon. Both lighting
  // contrasts are 0 at the hand-over, so the direction swap is invisible.
  const SWITCH = -0.14
  let contrast: number
  if (sunY > SWITCH) {
    u.uCloudLightDir.value.copy(env.sunDirection)
    contrast = smoothstep(SWITCH, -0.05, sunY)
    const silver = 1.15 * smoothstep(-0.07, 0.03, sunY) * (0.55 + 0.45 * smoothstep(0.0, 0.5, sunY))
    u.uCloudSilver.value.copy(env.sunColor).multiplyScalar(silver)
  } else {
    u.uCloudLightDir.value.copy(env.moonDirection)
    contrast = (1 - smoothstep(-0.2, SWITCH, sunY)) * moonUp * 0.85
    u.uCloudSilver.value.copy(MOON_SILVER).multiplyScalar(0.4 * moonUp * night * (1 - smoothstep(-0.2, SWITCH, sunY)))
  }
  // cloud shadows on the meadow: only with a well-risen sun
  const shadow = cloudsActive ? 0.36 * smoothstep(0.1, 0.38, sunY) : 0
  // cirrus: most striking around sunset, a faint veil by day, barely there at night
  const cirrus = 0.5 * (0.7 + 0.6 * env.golden) * (1 - 0.5 * night)
  // deep night: thinner, dimmer clouds, so the stars glimmer through their thin parts
  const deepNight = smoothstep(-0.08, -0.2, sunY)
  u.uCloudParams.value.set(contrast, lerp(1, 0.6, deepNight), shadow, cirrus)

  // palette colours → radiance: bright HDR whites by day, saturated colour when low
  const high = smoothstep(0.08, 0.5, sunY)
  u.uCloudLitHDR.value.copy(env.cloudLit).multiplyScalar(lerp(1.0, 1.5, high) * lerp(1, 0.5, deepNight))
  u.uCloudAmbient.value.copy(env.cloudShadow).multiplyScalar(lerp(0.9, 1.1, high) * lerp(1, 0.75, deepNight))

  // a low sun lights the cloud undersides warm (the clouds still see it shortly after it
  // has set for the meadow); a = low-sun factor (the tops shade toward the violet ambient)
  const lowSun = smoothstep(0.26, 0.03, sunY) * smoothstep(-0.11, -0.025, sunY)
  const sc = env.sunColor
  const sm = Math.max(sc.r, sc.g, sc.b, 1e-4)
  _c.setRGB(sc.r / sm, sc.g / sm, sc.b / sm).lerp(env.cloudLit, 0.4).multiplyScalar(0.9 * lowSun)
  u.uCloudGlow.value.set(_c.r, _c.g, _c.b, lowSun)

  // cirrus at ~8 km stays sunlit ≈3° longer than the meadow and glows after sunset
  const cirrusSun = smoothstep(-0.085, -0.025, sunY)
  _c.copy(env.cloudLit).multiplyScalar(1 + 0.5 * env.golden)
  _c2.copy(env.cloudShadow).multiplyScalar(0.9)
  u.uCirrusColor.value.copy(_c2).lerp(_c, saturate(Math.max(cirrusSun, 0.55 * moonUp * night)))
}

function updateCloudDrift(dt: number): void {
  // upper-air wind: the breeze heading smoothed over ~40 s, steadier and a little faster
  const k = 1 - Math.exp(-dt / 40)
  drift.dir.lerp(windState.direction, k)
  if (drift.dir.lengthSq() < 1e-6) drift.dir.set(1, 0)
  drift.dir.normalize()
  let speed = 6 + windState.strength * 7
  let vx = drift.dir.x
  let vz = drift.dir.y
  // Inverted World: the sky holds its breath (hush), starts to curl while reality
  // fractures and ends up flowing against the wind. Only the velocity turns; the
  // offsets keep integrating it, so the clouds never jump.
  const ws = worldState
  if (ws.blend > 0 || ws.fracture > 0 || ws.hush > 0) {
    invClock += dt
    const ang = Math.PI * ws.blend + ws.fracture * 1.5 * Math.sin(invClock * 0.8)
    const c = Math.cos(ang)
    const s = Math.sin(ang)
    vx = drift.dir.x * c - drift.dir.y * s
    vz = drift.dir.x * s + drift.dir.y * c
    speed *= (1 - 0.7 * ws.hush) * (1 + 0.45 * ws.blend + 0.6 * ws.fracture)
  }
  const dx = vx * speed * dt
  const dz = vz * speed * dt
  // texture lookups use (xz + offset) / period, so the pattern moves *with* the wind
  drift.base.set(wrap(drift.base.x - dx, CLOUD_LAYER.basePeriod), wrap(drift.base.y - dz, CLOUD_LAYER.basePeriod))
  // the puffs travel slightly faster and sideways: clouds slowly billow and evolve
  drift.detail.set(
    wrap(drift.detail.x - dx * 1.22 + dz * 0.18, CLOUD_LAYER.detailPeriod),
    wrap(drift.detail.y - dz * 1.22 - dx * 0.18, CLOUD_LAYER.detailPeriod),
  )
  // cirrus: faster jet-stream drift along its streak frame
  const along = (dx * CIRRUS_ALONG.x + dz * CIRRUS_ALONG.y) * 1.8
  const across = (-dx * CIRRUS_ALONG.y + dz * CIRRUS_ALONG.x) * 1.8
  drift.cirrus.set(
    wrap(drift.cirrus.x - along, CLOUD_LAYER.cirrusPeriodAlong),
    wrap(drift.cirrus.y - across, CLOUD_LAYER.cirrusPeriodAcross),
  )
  const u = atmosphereUniforms
  u.uCloudOffset.value.set(drift.base.x, drift.base.y, drift.detail.x, drift.detail.y)
  u.uCirrusOffset.value.copy(drift.cirrus)
}

/** Called every frame by the EnvironmentController right after the core uniforms. */
export function updateAtmosphereUniforms(env: EnvironmentState, dt: number): void {
  updateCloudDrift(Math.max(0, Math.min(dt, 0.1)))
  updateCloudLighting(env)
  updateSunDisc(env)
  updateMoonDisc(env)
  updateTwilight(env)
  updateInvertedSky(env)
  starRotation(env.hour, atmosphereUniforms.uStarRotation.value)
  atmosphereUniforms.uCloudOrigin.value.copy(cameraState.position)
}

// --- Inverted World sky ------------------------------------------------------------

/** seconds of Inverted-World sky animation (runs only while the world is not the garden) */
let invClock = 0
const INV_SILVER = srgb('#a9aebb')
const INV_LINING = srgb('#c00c14')
const INV_UNDERGLOW = srgb('#6a0a10')
const INV_HORIZON = srgb('#a00c12')
/** the thin high veil of the Inverted World: a dark, desaturated purple-grey */
const INV_CIRRUS = srgb('#1c1820')
const _v = new Vector3()

/**
 * Lining strength (radiance scale of uCloudSilver) in the Inverted World. The shader's
 * inverted lining lobe peaks at ~27 right next to the blood moon (sky.glsl, egCumulus), so
 * a thin backlit rim reaches ≈ 0.15 linear red there: about half the disc's own radiance,
 * never brighter than the moon and never pale (AgX turns bright reds pink).
 */
export const INV_LINING_STRENGTH = 0.05

/** Fractions of the inverted-sky effects for a blend (pure; exported for tests). */
export function invertedSkyAmounts(blend: number, reveal: number, visibility: number) {
  return {
    coverageFloor: 0.58 * smoothstep(0.1, 0.9, blend),
    // a slight clearing round the moon only: a strong one thinned the clouds in front of
    // it into wisps the surface search kept missing (white, blocky, streaked clouds)
    eye: 0.1 * blend * visibility,
    towers: 0.45 * smoothstep(0.2, 1, blend),
    stars: smoothstep(0.5, 1, blend),
    lining: visibility * (0.3 + 0.7 * reveal),
  }
}

/**
 * Colour of the Inverted World's cloud lining for a reveal (pure; exported for tests):
 * a cold, dim silver while the moon is eclipsed, deep crimson once it reveals. Linear
 * RGB, multiplied by `strength`.
 */
export function invertedLiningColor(reveal: number, strength: number, out: Color): Color {
  return out.copy(INV_SILVER).lerp(INV_LINING, smoothstep(0.05, 0.6, reveal)).multiplyScalar(strength)
}

/**
 * Inverted World (by the global blend; every value is left at its garden default while
 * blend = 0): clouds lit from behind by the blood moon (pale silver linings while it is
 * eclipsed, crimson once it reveals), heavier and darker cloud decks winding into a slow
 * vortex round the moon, a blood-red horizon glow, flickering stars.
 */
function updateInvertedSky(env: EnvironmentState): void {
  const u = atmosphereUniforms
  const b = worldState.blend
  if (b <= 0) {
    u.uSkyVortex.value.w = 0
    u.uSkyInv.value.set(0, 0, 0, 0)
    u.uSkyHorizonGlow.value.set(0, 0, 0, 0)
    return
  }
  const bm = worldUniforms.uBloodMoonDir.value
  const moon = worldUniforms.uBloodMoon.value
  const vis = moon.x
  const reveal = moon.z
  const a = invertedSkyAmounts(b, reveal, vis)

  // the blood moon becomes the clouds' light, behind them
  _v.copy(u.uCloudLightDir.value).lerp(bm, b)
  if (_v.lengthSq() < 1e-6) _v.copy(bm)
  u.uCloudLightDir.value.copy(_v.normalize())
  const p = u.uCloudParams.value
  p.x = lerp(p.x, 0.92, b) // strong directional contrast: lit rims, dark bodies
  p.y = lerp(p.y, 1.35, b) // denser, heavier decks
  p.w = lerp(p.w, 0.2, b) // only a thin high veil
  invertedLiningColor(reveal, INV_LINING_STRENGTH * a.lining, _c)
  u.uCloudSilver.value.lerp(_c, b)
  // with a low sun and at night the decks are near-black silhouettes: only their thin,
  // backlit rims catch the crimson light (the grey day decks keep their look)
  const lowSun = 1 - smoothstep(0.0, 0.2, env.sunDirection.y)
  u.uCloudLitHDR.value.multiplyScalar(lerp(1, lerp(0.75, 0.5, lowSun), b))
  u.uCloudAmbient.value.multiplyScalar(lerp(1, 0.8, b))
  // the high veil: dark and drained (it painted the upper sky crimson at sunset)
  _c.copy(INV_CIRRUS).multiplyScalar(lerp(1, 0.6, lowSun))
  u.uCirrusColor.value.lerp(_c, b * lowSun)
  // undersides glow a faint crimson (the burning horizon, the moon low under the deck)
  const sunset = smoothstep(0.3, 0.0, Math.abs(env.sunDirection.y + 0.02))
  _c.copy(INV_UNDERGLOW).multiplyScalar((0.04 + 0.07 * sunset) * (0.4 + 0.6 * vis * reveal))
  const g = u.uCloudGlow.value
  g.set(lerp(g.x, _c.r, b), lerp(g.y, _c.g, b), lerp(g.z, _c.b, b), lerp(g.w, 0.55, b))

  // the vortex: centred where the ray toward the moon crosses the cloud core
  const cam = cameraState.position
  const dy = Math.max(bm.y, 0.06)
  const t = (CLOUD_CORE - cam.y) / dy
  const horiz = t * Math.sqrt(Math.max(0, 1 - bm.y * bm.y))
  // (a gentle swirl: a strong twist sheared the deck in front of the moon into streaks)
  const twist = b * 0.9 * (1 + 0.15 * Math.sin(invClock * 0.031))
  u.uSkyVortex.value.set(cam.x + bm.x * t, cam.z + bm.z * t, Math.min(16000, Math.max(2500, 0.6 * horiz)), twist)
  u.uSkyInv.value.set(a.coverageFloor, a.eye, a.towers, a.stars)

  // blood-red horizon: a deep band burning at sunset, gathered toward the moon (and the
  // sun beside it), a faint ember all night
  const strength = b * (0.03 + 0.1 * sunset) * (0.5 + 0.5 * vis)
  u.uSkyHorizonGlow.value.set(INV_HORIZON.r * strength, INV_HORIZON.g * strength, INV_HORIZON.b * strength, 0.2 + 0.2 * sunset)
}

import { Color, Vector2, Vector3, Vector4, type IUniform } from 'three'
import { WORLD } from '../../config/world'
import type { EnvironmentState } from './environment'
import { atmosphereUniforms } from './atmosphereUniforms'
import { natureUniforms } from '../terrain/natureUniforms'
import { effectsUniforms } from '../effects/effectsUniforms'
import { worldUniforms } from '../world/worldUniforms'
import { interactionUniforms } from '../character/interaction/interactionUniforms'
import { treeUniforms } from '../tree/treeUniforms'
import { chapelUniforms } from '../chapel/chapelUniforms'

/**
 * Uniform objects shared *by reference* across every custom shader in the garden.
 * Materials merge this object into their uniforms (see `withSharedUniforms`), so a
 * single `.value` update per frame reaches all of them.
 *
 * GLSL declarations: src/shaders/common/uniforms.glsl (keep both in sync).
 *
 * Writers:
 *   EnvironmentController → time/celestial/sky/light/fog/cloud/phenomena uniforms
 *   WindSystem            → uWind*
 *   Fireflies             → uFireflyLights, uFireflyLightColor
 *   PerformanceManager    → uDistanceScale
 */
export const sharedUniforms = {
  uTime: { value: 0 },
  uTimeOfDay: { value: 12 },
  uDayFactor: { value: 1 },
  uNight: { value: 0 },

  uSunDirection: { value: new Vector3(0, 1, 0) },
  uMoonDirection: { value: new Vector3(0, -1, 0) },
  uSunColor: { value: new Color(1, 1, 1) },
  uMoonColor: { value: new Color(0.6, 0.7, 1) },

  uKeyLightDirection: { value: new Vector3(0, 1, 0) },
  uKeyLightColor: { value: new Color(1, 1, 1) },

  uSkyZenith: { value: new Color() },
  uSkyHorizon: { value: new Color() },
  uSkyHorizonSun: { value: new Color() },
  uSunGlow: { value: new Color() },
  uMoonGlow: { value: new Color() },
  uSkyGround: { value: new Color() },
  uHorizonSharpness: { value: 3 },

  uAmbientSky: { value: new Color() },
  uAmbientGround: { value: new Color() },

  uFogDensity: { value: 0.001 },
  uFogHeightFalloff: { value: 0.04 },
  uFogFar: { value: WORLD.fogFar as number },
  uMist: { value: 0 },
  uMistBaseHeight: { value: 0 },
  uMistColor: { value: new Color() },

  uCloudCoverage: { value: 0.4 },
  uCloudLit: { value: new Color() },
  uCloudShadow: { value: new Color() },

  uStarVisibility: { value: 0 },
  uFireflyActivity: { value: 0 },
  uTranslucency: { value: 0.4 },
  uDew: { value: 0 },
  uGolden: { value: 0 },

  uWindDirection: { value: new Vector2(1, 0) },
  uWindStrength: { value: 0.45 },
  uWindGust: { value: 0 },
  uWindScroll: { value: 0 },

  uFireflyLights: {
    value: Array.from({ length: WORLD.maxFireflyLights }, () => new Vector4(0, -1000, 0, 0)),
  },
  uFireflyLightColor: { value: new Color(1.0, 0.85, 0.35) },

  uDistanceScale: { value: 1 },
} satisfies Record<string, IUniform>

export type SharedUniforms = typeof sharedUniforms

/**
 * Every global uniform: the core set above plus the workstream extension points
 * (natureUniforms, atmosphereUniforms, effectsUniforms, worldUniforms). All bound by reference.
 */
export function globalUniforms(): Record<string, IUniform> {
  return Object.assign({}, sharedUniforms, natureUniforms, atmosphereUniforms, effectsUniforms, worldUniforms, interactionUniforms, treeUniforms, chapelUniforms)
}

/**
 * Returns a uniforms object containing all global uniforms (by reference) plus the
 * given material-specific uniforms. Use for ShaderMaterial / onBeforeCompile.
 */
export function withSharedUniforms<T extends Record<string, IUniform>>(own?: T): SharedUniforms & T {
  return Object.assign(globalUniforms(), own ?? ({} as T)) as SharedUniforms & T
}

/** Copies the environment into the shared uniforms. Called once per frame. */
export function applyEnvironmentToUniforms(env: EnvironmentState): void {
  const u = sharedUniforms
  u.uTimeOfDay.value = env.hour
  u.uDayFactor.value = env.dayFactor
  u.uNight.value = 1 - env.dayFactor

  u.uSunDirection.value.copy(env.sunDirection)
  u.uMoonDirection.value.copy(env.moonDirection)
  u.uSunColor.value.copy(env.sunColor)
  u.uMoonColor.value.copy(env.moonColor)

  u.uKeyLightDirection.value.copy(env.keyLightDirection)
  u.uKeyLightColor.value.copy(env.keyLightColor).multiplyScalar(env.keyLightIntensity)

  u.uSkyZenith.value.copy(env.skyZenith)
  u.uSkyHorizon.value.copy(env.skyHorizon)
  u.uSkyHorizonSun.value.copy(env.skyHorizonSun)
  u.uSunGlow.value.copy(env.sunGlow)
  u.uMoonGlow.value.copy(env.moonGlow)
  u.uSkyGround.value.copy(env.skyGround)
  u.uHorizonSharpness.value = env.horizonSharpness

  u.uAmbientSky.value.copy(env.ambientSky).multiplyScalar(env.ambientIntensity)
  u.uAmbientGround.value.copy(env.ambientGround).multiplyScalar(env.ambientIntensity)

  u.uFogDensity.value = env.fogDensity
  u.uFogHeightFalloff.value = env.fogHeightFalloff
  u.uMist.value = env.mist
  u.uMistColor.value.copy(env.mistColor)

  u.uCloudCoverage.value = env.cloudCoverage
  u.uCloudLit.value.copy(env.cloudLit)
  u.uCloudShadow.value.copy(env.cloudShadow)

  u.uStarVisibility.value = env.starVisibility
  u.uFireflyActivity.value = env.fireflyActivity
  u.uTranslucency.value = env.translucency
  u.uDew.value = env.dew
  u.uGolden.value = env.golden
}

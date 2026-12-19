import { Color, Vector3, Vector4, type IUniform } from 'three'
import type { WorldState } from './worldState'

/**
 * EXTENSION POINT — the dimension (garden ↔ Inverted World) uniforms.
 *
 * Bound into every garden material and every withSharedUniforms() ShaderMaterial (see
 * globalUniforms() in src/systems/lighting/sharedUniforms.ts). GLSL declarations and
 * helpers: src/shaders/common/world.glsl + worldFns.glsl (keep in sync).
 *
 * Writers
 *   DimensionController   uWorldWave, uWorldState, uWorldFx           (every frame)
 *   environment.ts        uBloodMoonDir, uBloodMoon, uBloodMoonLight, uInvLightning
 *   event manager         uInvStill, uInvFront, uInvShadow, uInvPulse, uInvGaze,
 *                         uInvFog, uInvSky, uInvFlies, uInvFliesAt
 *
 * Rule for every consumer: with uWorldState == (0, 0, 0, 0) and all uInv* amounts 0 the
 * garden must render exactly as before (every inverted term is mix(x, inverted, blend)
 * or multiplied by an amount that is 0 in the garden).
 */
export const worldUniforms = {
  /** xy = wave origin (world xz), z = front radius (m), w = front half-width (m) */
  uWorldWave: { value: new Vector4(0, 0, 1e7, 1) },
  /** x = blend outside the front, y = blend inside the front, z = global blend, w = hush */
  uWorldState: { value: new Vector4(0, 0, 0, 0) },
  /** x = fracture, y = settle, z = screen distortion, w = reduced effects (0/1) */
  uWorldFx: { value: new Vector4(0, 0, 0, 0) },

  /** unit vector toward the blood moon */
  uBloodMoonDir: { value: new Vector3(-0.9, 0.25, -0.35).normalize() },
  /** x = visibility 0..1, y = angular radius (rad), z = reveal (0 eclipsed .. 1 crimson), w = pulse 0..1 */
  uBloodMoon: { value: new Vector4(0, 0.07, 0, 0) },
  /** crimson moonlight colour × intensity (linear): halo, fog in-scatter, rim light */
  uBloodMoonLight: { value: new Color(0, 0, 0) },
  /** xyz = direction of the current lightning flash (unit), w = flash intensity 0..1 */
  uInvLightning: { value: new Vector4(0, 1, 0, 0) },

  /** motionless patch: xy centre (xz), z radius (m), w amount 0..1 */
  uInvStill: { value: new Vector4(0, 0, 1, 0) },
  /** travelling disturbance front: xy origin, z front radius (m), w amplitude (>0 gust, <0 windless wave) */
  uInvFront: { value: new Vector4(0, 0, 0, 0) },
  /** passing shadow: xy centre, z radius (m), w darkness 0..1 */
  uInvShadow: { value: new Vector4(0, 0, 1, 0) },
  /** crimson pulse ring: xy origin, z ring radius (m), w intensity 0..1 */
  uInvPulse: { value: new Vector4(0, 0, 0, 0) },
  /** x = flowers behind the viewer turn toward it, y = flowers turn to the moon, z = global stillness, w = moon brightening */
  uInvGaze: { value: new Vector4(0, 0, 0, 0) },
  /** drifting fog patch: xy centre, z radius (m), w density 0..1 */
  uInvFog: { value: new Vector4(0, 0, 1, 0) },
  /** x = cloud silhouette amount, y = silhouette azimuth (rad), z = moon change 0..1, w = reserved */
  uInvSky: { value: new Vector4(0, 0, 0, 0) },
  /** x = freeze 0..1, y = vanish 0..1 (group near uInvFliesAt), z = gather round the viewer 0..1, w = reserved */
  uInvFlies: { value: new Vector4(0, 0, 0, 0) },
  /** xy = centre of the vanishing group (xz), z = radius (m), w = reserved */
  uInvFliesAt: { value: new Vector4(0, 0, 1, 0) },
} satisfies Record<string, IUniform>

/** Copies the transition state into the uniforms (called by the DimensionController). */
export function applyWorldToUniforms(s: WorldState): void {
  const u = worldUniforms
  u.uWorldWave.value.set(s.wave.x, s.wave.z, s.wave.radius, s.wave.width)
  u.uWorldState.value.set(s.outer, s.inner, s.blend, s.hush)
  u.uWorldFx.value.set(s.fracture, s.settle, s.distortion, s.reducedEffects ? 1 : 0)
}

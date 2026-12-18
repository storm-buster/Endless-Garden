import { Vector2, Vector4, type IUniform } from 'three'

/**
 * EXTENSION POINT — owned by the Animation & Effects workstream.
 *
 * Extra *global* uniforms (bound into every garden material together with the core
 * shared uniforms). GLSL counterparts: src/shaders/particles/effectsUniforms.glsl
 * (keep both in sync). All entries exist from module load; their `.value` is updated
 * by the WindSystem (src/systems/wind/windSystem.ts).
 */
export const WIND_GUST_SLOTS = 4

export const effectsUniforms = {
  /**
   * World-space offset (m) the wind pattern has been advected by: the integral of
   * direction × speed. Used by wind.glsl instead of `uWindDirection * uWindScroll`, so a
   * veering wind translates the gust pattern instead of spinning it.
   */
  uWindOffset: { value: new Vector2(0, 0) },
  /**
   * Travelling gust bands (see egWindGustAt in wind.glsl):
   * x = along-wind centre in pattern space (m), y = width (m), z = amplitude (0 = unused), w = seed.
   */
  uWindGusts: { value: Array.from({ length: WIND_GUST_SLOTS }, () => new Vector4(0, 40, 0, 0)) },
} satisfies Record<string, IUniform>

import { WORLD } from '../../config/world'
import uniformsSrc from './uniforms.glsl?raw'
import noiseSrc from './noise.glsl?raw'
import terrainSrc from './terrain.glsl?raw'
import atmosphereSrc from './atmosphere.glsl?raw'
import windSrc from './wind.glsl?raw'
import lightingSrc from './lighting.glsl?raw'
import natureUniformsSrc from '../vegetation/natureUniforms.glsl?raw'
import atmosphereUniformsSrc from '../atmosphere/atmosphereUniforms.glsl?raw'
import effectsUniformsSrc from '../particles/effectsUniforms.glsl?raw'
import worldUniformsSrc from './world.glsl?raw'
import worldFnsSrc from './worldFns.glsl?raw'
import { TREE_GLSL, TREE_TERRAIN_GLSL } from '../../systems/tree/treeGlsl'
import { CHAPEL_GLSL, CHAPEL_TERRAIN_GLSL } from '../../systems/chapel/chapelGlsl'
import { LANDSCAPE_GLSL_EG } from '../../systems/terrain/landscape'
import { TRAIL_GLSL } from '../../systems/mountain/highlandsLayout'

/**
 * Shared GLSL chunks. Each chunk is include-guarded, so composing the same chunk twice
 * is harmless. Dependencies:
 *
 *   GLSL_DEFINES   — always first
 *   GLSL_UNIFORMS  — shared uniform declarations (+ workstream extension uniforms)
 *   GLSL_NOISE     — egHash2 / egNoise / egFbm (needs DEFINES)
 *   GLSL_WORLD     — egWorldBlendAt / egWorldFrontAt (garden ↔ Inverted World; needs UNIFORMS + NOISE)
 *   GLSL_TERRAIN   — egTerrainHeight / egTerrainNormal (needs NOISE)
 *   GLSL_ATMOSPHERE— egSkyGradient / egAtmosphereFog / egApplyFog (needs UNIFORMS)
 *   GLSL_WIND      — egWindWave / egWindVector / egBend (needs UNIFORMS + NOISE)
 *   GLSL_LIGHTING  — egFireflyIrradiance (needs UNIFORMS)
 *
 * Use `glslCommon()` to get everything in the right order.
 */
const seedMix = Math.imul(WORLD.seed >>> 0, 0x9e3779b9) >>> 0

export const GLSL_DEFINES = /* glsl */ `
#ifndef EG_DEFINES
#define EG_DEFINES
#define EG_SEED_MIX ${seedMix}u
#define EG_MAX_FIREFLY_LIGHTS ${WORLD.maxFireflyLights}
#endif
`

export const GLSL_UNIFORMS = [uniformsSrc, natureUniformsSrc, atmosphereUniformsSrc, effectsUniformsSrc, worldUniformsSrc].join('\n')
export const GLSL_NOISE = noiseSrc
export const GLSL_WORLD = worldFnsSrc
/** the terrain chunk carries the Tree of Eternity's pond basin (egTreeTerrainShape) */
export const GLSL_TERRAIN = TREE_TERRAIN_GLSL + '\n' + CHAPEL_TERRAIN_GLSL + '\n' + LANDSCAPE_GLSL_EG + '\n' + terrainSrc
/** Tree of Eternity + Chapel uniforms and helpers (needs UNIFORMS + NOISE) */
export const GLSL_TREE =
  TREE_TERRAIN_GLSL + '\n' + TREE_GLSL + '\n' + CHAPEL_TERRAIN_GLSL + '\n' + CHAPEL_GLSL + '\n#ifndef EG_TRAIL\n#define EG_TRAIL\n' + TRAIL_GLSL + '\n#endif\n'
export const GLSL_ATMOSPHERE = atmosphereSrc
export const GLSL_WIND = windSrc
export const GLSL_LIGHTING = lightingSrc

export interface GlslCommonOptions {
  terrain?: boolean
  atmosphere?: boolean
  wind?: boolean
  lighting?: boolean
}

/** Concatenates the shared chunks (defines, uniforms and noise are always included). */
export function glslCommon(opts: GlslCommonOptions = {}): string {
  const { terrain = true, atmosphere = true, wind = true, lighting = true } = opts
  return [
    GLSL_DEFINES,
    GLSL_UNIFORMS,
    GLSL_NOISE,
    GLSL_TREE,
    GLSL_WORLD,
    terrain ? GLSL_TERRAIN : '',
    atmosphere ? GLSL_ATMOSPHERE : '',
    wind ? GLSL_WIND : '',
    lighting ? GLSL_LIGHTING : '',
  ].join('\n')
}

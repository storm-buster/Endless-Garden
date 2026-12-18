import { Vector3, Vector4, type IUniform } from 'three'

/**
 * EXTENSION POINT — owned by the Procedural Nature workstream.
 *
 * Extra *global* uniforms (bound into every garden material together with the core
 * shared uniforms). Declare their GLSL counterparts in
 * src/shaders/vegetation/natureUniforms.glsl. Define all entries at module load.
 *
 *  uNatureViewPos  world position of the *main* camera. Vertex shaders use it for
 *                  LOD / distance fades instead of `cameraPosition`, which holds the
 *                  shadow camera during the shadow pass (keeps both passes identical).
 *  uNatureFade     x: flower LOD0 end, y: flower LOD1 end, z: flower fade end,
 *                  w: grass fade end (metres, before uDistanceScale). Written by the
 *                  Vegetation subsystem; the terrain colour field reads it so the
 *                  painted meadow takes over exactly where real plants thin out.
 */
export const natureUniforms: Record<string, IUniform> = {
  uNatureViewPos: { value: new Vector3(0, 2, 0) },
  uNatureFade: { value: new Vector4(10, 32, 140, 48) },
}

export const natureViewPos = natureUniforms.uNatureViewPos.value as Vector3
export const natureFade = natureUniforms.uNatureFade.value as Vector4

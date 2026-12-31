import { Color, Vector4, type IUniform } from 'three'

/**
 * EXTENSION POINT — Tree of Eternity global uniforms, merged into every garden material
 * through globalUniforms(). GLSL declarations + helpers: systems/tree/treeGlsl.ts.
 * Single writer: components/tree/TreeOfEternity.tsx. All neutral (no effect) until the tree
 * subsystem runs, and reset when it unmounts.
 */
export const treeUniforms = {
  /** x = corruption 0..1, y = canopy shade strength (0 = absent), z = heartbeat 0..1.5, w = breath 0..1 */
  uTreeState: { value: new Vector4(0, 0, 0, 0) },
  /** x = ring radius (m), y = amplitude, z = width (m), w = darkening 0..1 */
  uTreePulse: { value: new Vector4(0, 0, 12, 0) },
  uTreePulseColor: { value: new Color(1, 0.75, 0.35) },
  /** xyz = heart position (world), w = light intensity */
  uTreeHeart: { value: new Vector4(0, -1000, 0, 0) },
  uTreeHeartColor: { value: new Color(1, 0.8, 0.45) },
} satisfies Record<string, IUniform>

/** one-shot requests from other landmarks (the chapel's bell): a heartbeat of this strength */
export const treeRequests = { beat: 0 }

export function resetTreeUniforms(): void {
  const u = treeUniforms
  u.uTreeState.value.set(0, 0, 0, 0)
  u.uTreePulse.value.set(0, 0, 12, 0)
  u.uTreeHeart.value.set(0, -1000, 0, 0)
}

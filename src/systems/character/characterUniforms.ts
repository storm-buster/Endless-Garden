import { Color, Vector3, type IUniform } from 'three'

/**
 * Character uniforms shared by reference by every character material (both genders).
 * Single writer: the transform workstream (src/systems/character/transform), except
 * uChTime (assembler). All values are 0..1 unless noted; the garden state is the
 * initial value, so an un-driven character looks celestial.
 *
 *  uChCorrupt   overall transformation 0 celestial .. 1 fallen (non-spatial blends)
 *  uChSpread    corruption front (m of body path, see rig.computeSpread): vertices with
 *               aChSpread < uChSpread are corrupted. -1.2 = nothing (sword tip is -1.0),
 *               2.8 = everything. Sweeps during stage 2.
 *  uChHair      hair colour silver -> midnight black with crimson undertones
 *  uChGrow      geometry growth: hair length, cape expansion (stage 3)
 *  uChArmor     dark armour / crown / jagged pieces materialise (stage 3)
 *  uChEyes      crimson eye glow (stage 4 ignites it)
 *  uChSparkle   star sparkle in the celestial eyes (1 normal, dips to 0 in stage 1)
 *  uChCracks    crimson crack emission in clothing / armour / blade
 *  uChEnergy    dark energy aura / smoke around the body (stage 3, eases in stage 4)
 *  uChPendant   pendant glow (flickers in stage 1; 0 = dark)
 *  uChPulse     transient awakening pulse 0..1 (stage 4)
 *  uChRimColor  rim light colour * intensity (crimson moonlight in the Inverted World)
 *  uChRimDir    world direction toward the rim light source
 *  uChTime      seconds (uTime), for shader motion
 */
export const characterUniforms = {
  uChCorrupt: { value: 0 },
  uChSpread: { value: -1.2 },
  uChHair: { value: 0 },
  uChGrow: { value: 0 },
  uChArmor: { value: 0 },
  uChEyes: { value: 0 },
  uChSparkle: { value: 1 },
  uChCracks: { value: 0 },
  uChEnergy: { value: 0 },
  uChPendant: { value: 1 },
  uChPulse: { value: 0 },
  uChRimColor: { value: new Color(0, 0, 0) },
  uChRimDir: { value: new Vector3(0, 1, 0) },
  uChTime: { value: 0 },
} satisfies Record<string, IUniform>

/**
 * Per-character (per gender) uniforms. Writer: transform workstream (switch timeline).
 *  uChFade      1 fully present .. 0 dissolved (character switch)
 *  uChFadeMode  0 garden (golden light, petals) .. 1 Inverted World (shadow, crimson sparks)
 *  uChSeed      random seed per character (dissolve pattern)
 */
export interface CharacterInstanceUniforms extends Record<string, IUniform> {
  uChFade: IUniform<number>
  uChFadeMode: IUniform<number>
  uChSeed: IUniform<number>
}

export function createInstanceUniforms(seed: number): CharacterInstanceUniforms {
  return { uChFade: { value: 1 }, uChFadeMode: { value: 0 }, uChSeed: { value: seed } }
}

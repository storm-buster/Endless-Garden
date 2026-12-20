import type { Object3D } from 'three'
import type { QualityLevel } from '../../config/quality'
import type { BodyProfile } from './bodyProfile'
import type { Gender } from './characterState'
import type { CharacterInstanceUniforms } from './characterUniforms'
import type { CharacterRig } from './rig'

/**
 * Part / system interfaces between the character workstreams and the assembler
 * (src/components/character/Character.tsx, lead-owned).
 *
 * Build order per character (both genders are built once at mount and kept alive):
 *   rig = createRig(gender)
 *   parts = body, outfit (male|female: clothing + hair + accessories), sword
 *   rig.finalize(all SkinnedMeshes of all parts)
 *   animator = createAnimator(rig), secondary = createSecondaryMotion(rig)
 *
 * Per frame, for every character that is visible (uChFade > 0):
 *   root.position/rotation <- characterState
 *   animator.update(dt, time)        body bones (local quaternions; hips position)
 *   root.updateMatrixWorld(true)
 *   secondary.update(dt, time)       chain bones (hair, cloth, accessories)
 *   part.update(dt, time)            per-part animation (blink uniforms, sockets, particles)
 */
export interface PartContext {
  gender: Gender
  rig: CharacterRig
  profile: BodyProfile
  quality: QualityLevel
  instance: CharacterInstanceUniforms
}

export interface CharacterPart {
  name: string
  /**
   * Objects to add under rig.root. SkinnedMeshes must have identity transforms (they are
   * bound by the assembler); rigid pieces may instead be parented to rig.bones.* by the
   * part itself and simply not listed here.
   */
  objects: Object3D[]
  update?(dt: number, time: number): void
  dispose(): void
}

export type PartBuilder = (ctx: PartContext) => CharacterPart

export interface Animator {
  /** poses the body bones for this frame from characterState / gardenStore / worldState */
  update(dt: number, time: number): void
  dispose(): void
}

export interface SecondaryMotion {
  /** simulates rig.chains after the body pose (world matrices are current) */
  update(dt: number, time: number): void
  /** snap every chain to its animated rest shape (teleports, first frame, character switch) */
  reset(): void
  dispose(): void
}

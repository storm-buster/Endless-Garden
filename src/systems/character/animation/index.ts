import type { CharacterRig } from '../rig'
import type { Animator } from '../types'

/** STUB (replaced by the animation workstream): keeps the bind pose. */
export function createAnimator(rig: CharacterRig): Animator {
  void rig
  return { update: () => {}, dispose: () => {} }
}
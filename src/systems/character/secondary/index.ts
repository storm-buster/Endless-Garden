import type { CharacterRig } from '../rig'
import type { SecondaryMotion } from '../types'

/** STUB (replaced by the secondary-motion workstream): chains keep their bind shape. */
export function createSecondaryMotion(rig: CharacterRig): SecondaryMotion {
  void rig
  return { update: () => {}, reset: () => {}, dispose: () => {} }
}
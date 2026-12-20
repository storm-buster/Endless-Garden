import type { CharacterRig } from '../rig'
import type { SecondaryMotion } from '../types'
import { createSecondarySolver } from './solver'

export { createSecondarySolver, type SecondarySolver } from './solver'
export { buildBodyCapsules, capsuleSurfaceDistance, updateCapsules, type BodyCapsules } from './capsules'

/**
 * Secondary motion (hair, cloth, accessories) of one character: simulates every chain
 * in `rig.chains` (the list is final when this is created) - see solver.ts.
 */
export function createSecondaryMotion(rig: CharacterRig): SecondaryMotion {
  return createSecondarySolver(rig)
}

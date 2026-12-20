import { gardenStore } from '../../../stores/useGardenStore'
import { characterState, type Gender } from '../characterState'
import type { CharacterInstanceUniforms } from '../characterUniforms'

/**
 * STUB (replaced by the transform workstream): instant character switch, no corruption.
 * Called by the assembler once per frame before the characters are posed.
 */
export function updateTransformation(dt: number, time: number, instances: Record<Gender, CharacterInstanceUniforms>): void {
  void dt
  void time
  const want = gardenStore.getState().character
  characterState.gender = want
  instances.male.uChFade.value = want === 'male' ? 1 : 0
  instances.female.uChFade.value = want === 'female' ? 1 : 0
}
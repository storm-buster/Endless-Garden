import type { CharacterPart, PartContext } from '../types'

/** STUB (replaced by the owning workstream): returns no geometry. */
export function buildFemaleOutfit(ctx: PartContext): CharacterPart {
  void ctx
  return { name: 'outfit-female', objects: [], dispose: () => {} }
}
import type { CharacterPart, PartContext } from '../types'

/** STUB (replaced by the owning workstream): returns no geometry. */
export function buildMaleOutfit(ctx: PartContext): CharacterPart {
  void ctx
  return { name: 'outfit-male', objects: [], dispose: () => {} }
}
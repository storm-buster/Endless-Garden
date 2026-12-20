import type { CharacterPart, PartContext } from '../types'

/** STUB (replaced by the owning workstream): returns no geometry. */
export function buildSword(ctx: PartContext): CharacterPart {
  void ctx
  return { name: 'sword', objects: [], dispose: () => {} }
}
import type { CharacterPart, PartContext } from '../types'

/** STUB (replaced by the owning workstream): returns no geometry. */
export function buildBody(ctx: PartContext): CharacterPart {
  void ctx
  return { name: 'body', objects: [], dispose: () => {} }
}
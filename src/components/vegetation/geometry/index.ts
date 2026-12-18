import type { BufferGeometry } from 'three'
import { SPECIES_COUNT } from '../../../systems/terrain/species'
import { buildLavender } from './lavender'
import { buildPoppy } from './poppy'
import { buildDaisy } from './daisy'
import { buildCosmos } from './cosmos'
import { buildCornflower } from './cornflower'
import { buildButtercup } from './buttercup'
import { buildChamomile } from './chamomile'
import { buildLupine } from './lupine'
import { buildLace } from './lace'

export type Lod = 0 | 1 | 2

/** Builders indexed by species id (SPECIES_INDEX order). */
export const SPECIES_BUILDERS: ReadonlyArray<(lod: Lod) => BufferGeometry> = [
  buildLavender,
  buildPoppy,
  buildDaisy,
  buildCosmos,
  buildCornflower,
  buildButtercup,
  buildChamomile,
  buildLupine,
  buildLace,
]

if (SPECIES_BUILDERS.length !== SPECIES_COUNT) throw new Error('one builder per species required')

/** Triangle budgets per LOD (per plant instance). Builders must stay within them. */
export const TRIANGLE_BUDGET: Record<Lod, number> = { 0: 900, 1: 160, 2: 24 }

const cache = new Map<string, BufferGeometry>()

/** Cached geometry for (species, lod). Shared by every chunk; dispose with disposeSpeciesGeometries(). */
export function speciesGeometry(species: number, lod: Lod): BufferGeometry {
  const key = `${species}:${lod}`
  let g = cache.get(key)
  if (!g) {
    g = SPECIES_BUILDERS[species](lod)
    g.name = `flower-${species}-lod${lod}`
    cache.set(key, g)
  }
  return g
}

export function disposeSpeciesGeometries(): void {
  for (const g of cache.values()) g.dispose()
  cache.clear()
}

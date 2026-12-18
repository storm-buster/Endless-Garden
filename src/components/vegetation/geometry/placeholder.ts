import { Vector3, type BufferGeometry } from 'three'
import { GeoBuilder, PART_CENTRE, PART_PETAL, PART_STEM, disc, lin, petal, tube } from './kit'
import type { SpeciesDef } from '../../../systems/terrain/species'

/**
 * Generic placeholder flower (stem + simple radial bloom). Used until a species has
 * its own builder; also documents the minimum a builder must produce.
 */
export function buildPlaceholder(species: SpeciesDef, lod: 0 | 1 | 2): BufferGeometry {
  const height = (species.height[0] + species.height[1]) / 2
  const b = new GeoBuilder()
  const stem = lin(species.stem)
  const top = new Vector3(0.02, height * 0.97, 0)
  if (lod === 2) {
    tube(b, [new Vector3(0, 0, 0), top], 0.004, 3, stem)
    disc(b, top, new Vector3(0, 1, 0), 0.03, 5, lin('#ffffff'), PART_PETAL)
    return b.build(height)
  }
  const path = [new Vector3(0, 0, 0), new Vector3(0.01, height * 0.5, 0), top]
  tube(b, path, (t) => 0.0035 * (1 - t * 0.4), lod === 0 ? 5 : 3, stem, PART_STEM, (t) => t * 0.2)
  const n = lod === 0 ? 8 : 5
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2
    const dir = new Vector3(Math.cos(a), 0.15, Math.sin(a)).normalize()
    petal(b, {
      origin: top,
      dir,
      up: new Vector3(0, 1, 0),
      length: 0.03,
      width: 0.016,
      cup: 0.3,
      segments: lod === 0 ? [3, 2] : [1, 2],
      color: (t) => lin('#ffffff').multiplyScalar(0.85 + 0.15 * t),
    })
  }
  disc(b, top.clone().add(new Vector3(0, 0.002, 0)), new Vector3(0, 1, 0), 0.008, lod === 0 ? 8 : 5, lin(species.centre), PART_CENTRE, 0.004)
  return b.build(height)
}

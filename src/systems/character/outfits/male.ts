import { DoubleSide, FrontSide, SkinnedMesh, type Side } from 'three'
import { createCharacterMaterial } from '../characterMaterial'
import type { CharacterPart, PartContext } from '../types'
import { buildMaleGeos } from './male/build'
import {
  M_ARMOR_COLOR,
  M_CAPE_COLOR,
  M_COAT_COLOR,
  M_COLLAR_COLOR,
  M_CRYSTAL_COLOR,
  M_FRAGMENT_NORMAL,
  M_FRAGMENT_PARS,
  M_FRAGMENT_PARS_HAIR,
  M_GEM_COLOR,
  M_HAIR_COLOR,
  M_HAIR_LIGHT,
  M_INNER_COLOR,
  M_LEATHER_COLOR,
  M_METAL_COLOR,
  M_METAL_LIGHT,
  M_TROUSER_COLOR,
  M_VERTEX_ARMOR,
  M_VERTEX_BASE,
  M_VERTEX_CAPE,
  M_VERTEX_HAIR,
  M_VERTEX_PARS,
  M_VERTEX_PARS_HAIR,
} from './male/glsl'
import type { Geo } from './male/geo'

/**
 * Male outfit (KAIEN): everything he WEARS (ivory coat with gold embroidery and teal
 * lining, teal inner tunic, trousers, boots, gloves, gold accessories, white high collar
 * with teal inner trim + gold border, golden four-petal brooch / coat flowers with teal
 * gems, gold flower earring with a turquoise drop on his LEFT ear, crystal pendant,
 * half-cape, layered burgundy hair with one golden strand) plus the Fallen Monarch's extra
 * pieces (armour collar, jagged pauldrons, greaves, torn royal cape). Both forms live in
 * the same meshes; the character uniforms drive colour, growth (uChGrow), armour
 * materialisation (uChArmor), cracks and the corruption front.
 */
export const MALE_CHAIN_LOG: string[] = []

export function buildMaleOutfit(ctx: PartContext): CharacterPart {
  // debug isolation switch: ?maleoutfit=0 builds nothing
  if (typeof location !== 'undefined' && /[?&]maleoutfit=0/.test(location.search)) return { name: 'outfit-male', objects: [], dispose: () => {} }
  const geos = buildMaleGeos(ctx)
  MALE_CHAIN_LOG.length = 0
  MALE_CHAIN_LOG.push(...geos.chains)
  const disposers: Array<() => void> = []
  const objects: SkinnedMesh[] = []
  const add = (
    name: string,
    geo: Geo,
    color: string,
    opts: { side?: Side; vertex?: string; light?: string; metalness?: number; roughness?: number; castShadow?: boolean; vertexPars?: string; fragmentPars?: string } = {},
  ) => {
    if (geo.count === 0) return
    const set = createCharacterMaterial(ctx, {
      name: `male-${name}`,
      params: { color: 0xffffff, metalness: opts.metalness ?? 0, roughness: opts.roughness ?? 0.7, side: opts.side ?? FrontSide },
      vertexPars: `${M_VERTEX_PARS}\n${opts.vertexPars ?? ''}`,
      vertexObject: opts.vertex ?? M_VERTEX_BASE,
      fragmentPars: `${M_FRAGMENT_PARS}\n${opts.fragmentPars ?? ''}`,
      fragmentColor: color,
      fragmentNormal: M_FRAGMENT_NORMAL,
      fragmentLight: `${opts.light ?? ''}\n${M_METAL_LIGHT}`,
    })
    const geometry = geo.build(ctx.rig)
    const mesh = new SkinnedMesh(geometry, set.material)
    mesh.name = `male-${name}`
    mesh.customDepthMaterial = set.depthMaterial
    mesh.frustumCulled = false
    if (opts.castShadow === false) mesh.userData.castShadow = false
    objects.push(mesh)
    disposers.push(() => {
      geometry.dispose()
      set.dispose()
    })
  }
  add('coat', geos.coat, M_COAT_COLOR, { side: DoubleSide, roughness: 0.8 })
  add('collar', geos.collar, M_COLLAR_COLOR, { side: DoubleSide, roughness: 0.8 })
  add('inner', geos.inner, M_INNER_COLOR)
  add('trousers', geos.trousers, M_TROUSER_COLOR)
  add('leather', geos.leather, M_LEATHER_COLOR, { roughness: 0.55 })
  add('metal', geos.metal, M_METAL_COLOR, { metalness: 0.9, roughness: 0.3 })
  add('armor', geos.armor, M_ARMOR_COLOR, { vertex: M_VERTEX_ARMOR, side: DoubleSide, metalness: 0.9, roughness: 0.3 })
  add('cape', geos.cape, M_CAPE_COLOR, { vertex: M_VERTEX_CAPE, side: DoubleSide, roughness: 0.8 })
  add('hair', geos.hair, M_HAIR_COLOR, { vertex: M_VERTEX_HAIR, light: M_HAIR_LIGHT, roughness: 0.6, vertexPars: M_VERTEX_PARS_HAIR, fragmentPars: M_FRAGMENT_PARS_HAIR })
  add('crystal', geos.crystal, M_CRYSTAL_COLOR, { roughness: 0.1, castShadow: false })
  add('gem', geos.gem, M_GEM_COLOR, { roughness: 0.1, castShadow: false })
  return {
    name: 'outfit-male',
    objects,
    dispose: () => {
      for (const d of disposers) d()
    },
  }
}

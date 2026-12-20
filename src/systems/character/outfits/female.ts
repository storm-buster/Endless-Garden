import { SkinnedMesh, type BufferGeometry, type Object3D } from 'three'
import type { CharacterPart, PartContext } from '../types'
import { buildAccessories, FEMALE_ACCESSORY_CHAINS } from './female/accessories'
import { buildBodice, buildBoots, buildCape, buildGloves, buildSash, buildSkirt, FEMALE_GARMENT_CHAINS } from './female/garments'
import { merge, qualityScale } from './female/geo'
import { buildHair, FEMALE_HAIR_CHAINS } from './female/hair'
import { createFemaleMaterials } from './female/materials'

/**
 * Celestial Maiden / Fallen Empress outfit: dress (bodice, skirt panels on chains, outer
 * asymmetrical layer, drape, sash), cape (chain sheet), boots, gloves, hair (cap, fringe,
 * side locks, long curtain on chains), metal ornaments / armour and gems. Built once;
 * the fallen form is driven entirely by the character uniforms (see female/materials.ts).
 */
export function buildFemaleOutfit(ctx: PartContext): CharacterPart {
  FEMALE_GARMENT_CHAINS.length = 0
  FEMALE_HAIR_CHAINS.length = 0
  FEMALE_ACCESSORY_CHAINS.length = 0
  const q = qualityScale(ctx.quality)
  const mats = createFemaleMaterials(ctx)

  const fabric: BufferGeometry[] = [
    buildBodice(ctx, q),
    buildSash(ctx, q),
    ...buildSkirt(ctx, q),
    ...buildCape(ctx, q),
    ...buildBoots(ctx, q),
    ...buildGloves(ctx, q),
  ]
  const hair = buildHair(ctx, q)
  const acc = buildAccessories(ctx, q)
  fabric.push(...acc.fabric)

  const objects: Object3D[] = []
  const geos: BufferGeometry[] = []
  const make = (name: string, list: BufferGeometry[], set: typeof mats.fabric) => {
    const g = merge(list)
    geos.push(g)
    const mesh = new SkinnedMesh(g, set.material)
    mesh.name = name
    mesh.customDepthMaterial = set.depthMaterial
    mesh.frustumCulled = false
    objects.push(mesh)
    return mesh
  }
  make('female-fabric', fabric, mats.fabric)
  make('female-hair', hair, mats.hair)
  make('female-metal', acc.metal, mats.metal)
  const gemMesh = make('female-gems', acc.gems, mats.gem)
  gemMesh.userData.castShadow = false

  return {
    name: 'outfit-female',
    objects,
    dispose() {
      for (const g of geos) g.dispose()
      mats.dispose()
    },
  }
}

/** chain names of the last build (report / debugging) */
export function femaleOutfitChains(): string[] {
  return [...FEMALE_GARMENT_CHAINS, ...FEMALE_HAIR_CHAINS, ...FEMALE_ACCESSORY_CHAINS]
}

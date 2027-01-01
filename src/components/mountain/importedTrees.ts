import { Box3, BufferGeometry, DoubleSide, FrontSide, Mesh, MeshStandardMaterial, type Texture } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'

/**
 * Phase 7A.4 — CC0 trees from Quaternius' Stylized Nature MegaKit (Standard), stored in
 * public/assets/environment/trees (see ASSETS.md there). Each model is loaded once,
 * normalised to unit height with its base at y = 0, and split into bark / foliage parts
 * whose geometry is shared by the instanced meshes. Foliage keeps its alpha-tested
 * needle cards (MASK in the source glTF), double-sided; bark is single-sided.
 */
const BASE = '/assets/environment/trees/'
/** by ecosystem variant: 0 tall pine, 1 fir, 2 spruce, 3 young pine, 4 wind-shaped, 5 broadleaf */
export const TREE_MODELS = ['Pine_3', 'Pine_1', 'Pine_4', 'Pine_5', 'Pine_2', 'CommonTree_3'] as const

export interface TreePart {
  geo: BufferGeometry
  foliage: boolean
  map: Texture | null
}

export async function loadImportedTrees(): Promise<TreePart[][]> {
  const loader = new GLTFLoader()
  return Promise.all(
    TREE_MODELS.map(async (name) => {
      const gltf = await loader.loadAsync(`${BASE}${name}.gltf`)
      gltf.scene.updateMatrixWorld(true)
      const box = new Box3().setFromObject(gltf.scene)
      const h = Math.max(1e-3, box.max.y - box.min.y)
      const parts: TreePart[] = []
      gltf.scene.traverse((o) => {
        const m = o as Mesh
        if (!m.isMesh) return
        const src = (Array.isArray(m.material) ? m.material[0] : m.material) as MeshStandardMaterial
        const g = m.geometry.clone()
        g.applyMatrix4(m.matrixWorld)
        g.translate(0, -box.min.y, 0)
        g.scale(1 / h, 1 / h, 1 / h)
        parts.push({ geo: g, foliage: /lea/i.test(src.name), map: src.map ?? null })
      })
      return parts
    }),
  )
}

const WIND_VERTEX = /* glsl */ `
  {
    float itWb = 0.0;
    vec3 itO = vec3(0.0);
    #ifdef USE_INSTANCING
      itO = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
      itWb = egWorldBlendAt(itO.xz);
    #endif
    // gentle sway: grows with height (bases stay put), phase varies per tree
    float itH = clamp(transformed.y, 0.0, 1.0);
    float itPh = dot(itO.xz, vec2(0.071, 0.113));
    float itS = (0.35 + uWindStrength) * itH * itH * 0.012 * IT_SWAY;
    transformed.x += itS * sin(uTime * 1.3 + itPh + transformed.y * 2.0);
    transformed.z += itS * 0.7 * sin(uTime * 1.1 + itPh * 1.7);
    vItWb = itWb;
    vItH = itH;
  }
`

/** shared garden materials for the imported trees (cached per texture + part kind) */
export function importedTreeMaterial(foliage: boolean, map: Texture | null) {
  return createGardenMaterial({
    name: foliage ? 'alpine-foliage' : 'alpine-bark',
    lighting: 'lambert',
    translucency: foliage ? 0.35 : 0,
    params: foliage
      ? { map, alphaTest: 0.42, side: DoubleSide, color: 0xf2fff0 }
      : { map, side: FrontSide, color: 0xb3a89c },
    vertexPars: /* glsl */ `
      #define IT_SWAY ${foliage ? '1.0' : '0.35'}
      varying float vItWb;
      varying float vItH;
    `,
    // foliage: normals bent outward from the crown axis (soft volumetric canopy light instead
    // of the noisy per-card normals that read as dark flat sheets)
    vertexNormal: foliage
      ? 'objectNormal = normalize(mix(objectNormal, normalize(vec3(position.x, (position.y - 0.55) * 0.6, position.z) + vec3(0.0, 0.25, 0.0)), 0.65));'
      : '',
    vertexObject: WIND_VERTEX,
    fragmentPars: /* glsl */ `
      varying float vItWb;
      varying float vItH;
    `,
    fragmentColor: foliage
      ? /* glsl */ `
        // darker inner / lower canopy, fresher crown
        diffuseColor.rgb *= 0.8 + 0.32 * vItH;
        if (vItWb > 0.0) {
          // Inverted World: withered grey-brown needles, the thinnest ones fall away
          float itL = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.13, 0.1) * (0.6 + 1.8 * itL), vItWb);
          diffuseColor.a *= 1.0 - 0.35 * vItWb;
        }
      `
      : /* glsl */ `
        // contact shading near the ground
        // weathered grey-brown bark (the source map reads red), contact shading at the base
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11))) * vec3(1.05, 0.93, 0.8), 0.55);
        diffuseColor.rgb *= 0.6 + 0.4 * smoothstep(0.0, 0.12, vItH);
        if (vItWb > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.018, 0.018), vItWb);
      `,
  })
}

import { useEffect, useMemo } from 'react'
import { Color, InstancedMesh, Matrix4, Quaternion, Vector3 } from 'three'
import { SPECIES, SPECIES_INDEX, type SpeciesName } from '../../systems/terrain/species'
import { terrainHeight } from '../../systems/terrain/heightField'
import { startup } from '../../config/startup'
import { WORLD } from '../../config/world'
import { DEG2RAD, mulberry32 } from '../../utils/math'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { speciesGeometry, TRIANGLE_BUDGET, type Lod } from './geometry'
import { createFlowerMaterial, NO_FADE } from './flowerMaterial'

/**
 * Development harness: a small bed of one species (or all nine) right in front of the
 * camera, rendered with the real flower material, wind and lighting.
 *
 *   ?only=controls,atmosphere,terrain,preview&species=poppy&lod=0
 *   ?only=controls,atmosphere,terrain,preview&species=all&lod=1
 *
 * Parameters: species (name | id 0-8 | all), lod (0|1|2), n (plants per bed, default 24),
 * spread (bed radius in metres, default 0.9), dist (metres in front of the camera).
 * Inverted World QA: add &cfdbg=<behaviour>[,<family>] (see flowerMaterial.ts).
 */
const params = new URLSearchParams(typeof window !== 'undefined' ? window.location.search : '')

function speciesFromParam(p: string): number {
  const id = Number(p)
  if (p.trim() !== '' && Number.isInteger(id)) return Math.max(0, Math.min(SPECIES.length - 1, id))
  return SPECIES_INDEX[p as SpeciesName] ?? 0
}

export default function FlowerPreview() {
  const { meshes, dispose } = useMemo(() => {
    const speciesParam = params.get('species') ?? 'all'
    const lod = Math.max(0, Math.min(2, Number(params.get('lod') ?? 0))) as Lod
    const n = Math.max(1, Number(params.get('n') ?? 24))
    const spread = Number(params.get('spread') ?? 0.9)
    const dist = Number(params.get('dist') ?? 2.4)
    const list =
      speciesParam === 'all'
        ? SPECIES.map((s) => s.id)
        : [speciesFromParam(speciesParam)]
    const pose = startup.cam ?? { ...WORLD.spawn }
    const yaw = pose.yawDeg * DEG2RAD
    const fwd = new Vector3(-Math.sin(yaw), 0, -Math.cos(yaw))
    const right = new Vector3(Math.cos(yaw), 0, -Math.sin(yaw))
    const rand = mulberry32(42)
    const meshes: InstancedMesh[] = []
    const sets: { dispose: () => void }[] = []
    const m = new Matrix4()
    const q = new Quaternion()
    const qTilt = new Quaternion()
    const s = new Vector3()
    const p = new Vector3()
    const c = new Color()
    list.forEach((id, k) => {
      const sp = SPECIES[id]
      const geometry = speciesGeometry(id, lod)
      const tris = (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3
      if (tris > TRIANGLE_BUDGET[lod]) console.warn(`[preview] ${sp.name} lod${lod}: ${tris} triangles > budget ${TRIANGLE_BUDGET[lod]}`)
      const refHeight = (sp.height[0] + sp.height[1]) / 2
      const set = createFlowerMaterial({ species: sp, refHeight, fade: NO_FADE })
      sets.push(set)
      const mesh = new InstancedMesh(geometry, set.material, n)
      mesh.customDepthMaterial = set.depthMaterial
      mesh.castShadow = true
      mesh.receiveShadow = true
      // beds side by side across the view when previewing several species
      const lateral = (k - (list.length - 1) / 2) * (spread * 2.3)
      const centre = new Vector3(pose.x, 0, pose.z)
        .addScaledVector(fwd, dist + (list.length > 1 ? Math.abs(lateral) * 0.35 : 0))
        .addScaledVector(right, lateral)
      for (let i = 0; i < n; i++) {
        const r = Math.sqrt(rand()) * spread
        const a = rand() * Math.PI * 2
        p.set(centre.x + Math.cos(a) * r, 0, centre.z + Math.sin(a) * r)
        p.y = terrainHeight(p.x, p.z)
        q.setFromAxisAngle(new Vector3(0, 1, 0), rand() * Math.PI * 2)
        qTilt.setFromAxisAngle(new Vector3(1, 0, 0), (rand() - 0.5) * 0.12)
        q.multiply(qTilt)
        const h = sp.height[0] + (sp.height[1] - sp.height[0]) * rand()
        const k2 = h / refHeight
        s.set(k2, k2, k2)
        m.compose(p, q, s)
        mesh.setMatrixAt(i, m)
        const u = rand()
        const vi = u < sp.variantWeights[0] ? 0 : u < sp.variantWeights[0] + sp.variantWeights[1] ? 1 : 2
        c.setStyle(sp.petals[vi])
        mesh.setColorAt(i, c)
      }
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.computeBoundingSphere()
      meshes.push(mesh)
    })
    return {
      meshes,
      dispose: () => {
        for (const mesh of meshes) mesh.dispose()
        for (const set of sets) set.dispose()
      },
    }
  }, [])

  useEffect(() => dispose, [dispose])
  useSubsystemReady('preview', true)
  return (
    <>
      {meshes.map((mesh) => (
        <primitive key={mesh.uuid} object={mesh} />
      ))}
    </>
  )
}

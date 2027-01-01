import { useEffect, useMemo, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  Box3,
  BufferAttribute,
  DynamicDrawUsage,
  Frustum,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Matrix4,
  Mesh,
  Sphere,
  Vector3,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { WORLD } from '../../config/world'
import { useQuality } from '../../hooks/useQuality'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { natureViewPos } from '../../systems/terrain/natureUniforms'
import {
  TERRAIN_PATCH,
  createTerrainLodConfig,
  createTerrainSelection,
  selectTerrainNodes,
} from '../../systems/terrain/terrainLod'
import { createTerrainMaterial } from './terrainMaterial'
import { AB_VARIANTS, abTick } from './debugAb'

/**
 * Endless terrain — CDLOD (see systems/terrain/terrainLod.ts).
 *
 * One shared 16×16-quad patch is instanced over a camera-centred quadtree that reaches
 * past the fog distance. Vertices are displaced on the GPU by egTerrainHeight() (the
 * exact twin of terrainHeight(), so CPU-placed plants sit on the ground) and morph
 * continuously between LOD levels: crack-free, no skirts, no popping, no swimming.
 *
 * Two instanced draws share the material:
 *  - near: every leaf within the shadow distance (not frustum culled, casts shadows),
 *  - far:  frustum-culled leaves beyond it (receives shadows only).
 */
const MAX_NODES = 4096
// culling box half-height: must cover the Celestial Peaks (~1.8 km) and the Whispering Valley
const HEIGHT_BOUND = 1900

function createPatchAttributes(n: number) {
  const row = n + 1
  const pos = new Float32Array(row * row * 3)
  let k = 0
  for (let j = 0; j <= n; j++) {
    for (let i = 0; i <= n; i++) {
      pos[k++] = i
      pos[k++] = 0
      pos[k++] = j
    }
  }
  const idx = new Uint16Array(n * n * 6)
  k = 0
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * row + i
      const b = a + 1
      const c = a + row
      const d = c + 1
      // counter-clockwise seen from above, every quad split along the same diagonal
      idx[k++] = a
      idx[k++] = c
      idx[k++] = b
      idx[k++] = b
      idx[k++] = c
      idx[k++] = d
    }
  }
  return { position: new BufferAttribute(pos, 3), index: new BufferAttribute(idx, 1) }
}

function createNodeGeometry(patch: ReturnType<typeof createPatchAttributes>) {
  const g = new InstancedBufferGeometry()
  g.setIndex(patch.index)
  g.setAttribute('position', patch.position)
  const nodes = new InstancedBufferAttribute(new Float32Array(MAX_NODES * 4), 4)
  nodes.setUsage(DynamicDrawUsage)
  g.setAttribute('aNode', nodes)
  g.instanceCount = 0
  // culling is done per node on the CPU
  g.boundingSphere = new Sphere(new Vector3(), 1e7)
  return { geometry: g, nodes }
}

export default function Terrain() {
  const quality = useQuality()
  const camera = useThree((s) => s.camera)
  const [ready, setReady] = useState(false)

  const res = useMemo(() => {
    // finer near-ground vertex spacing on presets with a larger detailed-terrain radius
    const spacing0 = Math.min(1.5, Math.max(0.75, 6 / quality.terrainChunkRadius))
    const cfg = createTerrainLodConfig(spacing0, WORLD.fogFar * 1.12)
    const patch = createPatchAttributes(TERRAIN_PATCH)
    const near = createNodeGeometry(patch)
    const far = createNodeGeometry(patch)
    const dbg = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('vgdbg') ?? '' : ''
    const set = createTerrainMaterial(cfg, dbg)
    const abList = (typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('vgabv') ?? '' : '').split(',')
    const abSets = AB_VARIANTS > 1 ? abList.slice(0, AB_VARIANTS).map((d) => createTerrainMaterial(cfg, d)) : []

    const nearMesh = new Mesh(near.geometry, set.material)
    nearMesh.name = 'terrain-near'
    nearMesh.customDepthMaterial = set.depthMaterial
    nearMesh.castShadow = quality.shadows && !dbg.includes('nocast')
    nearMesh.receiveShadow = quality.shadows && !dbg.includes('norecv')
    nearMesh.frustumCulled = false
    nearMesh.matrixAutoUpdate = false
    // drawn after the vegetation so blades in front reject terrain fragments early
    nearMesh.renderOrder = 2

    const farMesh = new Mesh(far.geometry, set.material)
    farMesh.name = 'terrain-far'
    farMesh.receiveShadow = quality.shadows && !dbg.includes('norecv')
    farMesh.frustumCulled = false
    farMesh.matrixAutoUpdate = false
    farMesh.renderOrder = 2

    const shadowRadius = quality.shadows ? quality.shadowDistance + 30 : 0
    return {
      cfg,
      near,
      far,
      set,
      nearMesh,
      farMesh,
      shadowRadius,
      selection: createTerrainSelection(1024),
      abSets,
      patch,
    }
  }, [quality])

  useEffect(
    () => () => {
      res.near.geometry.dispose()
      res.far.geometry.dispose()
      res.set.dispose()
      for (const s of res.abSets) s.dispose()
    },
    [res],
  )

  const scratch = useMemo(
    () => ({ frustum: new Frustum(), m: new Matrix4(), box: new Box3() }),
    [],
  )

  useFrame(() => {
    const { cfg, selection, near, far, nearMesh, farMesh, shadowRadius } = res
    if (res.abSets.length > 1) {
      const ab = res.abSets[abTick()]
      nearMesh.material = ab.material
      farMesh.material = ab.material
      nearMesh.customDepthMaterial = ab.depthMaterial
    }
    camera.updateMatrixWorld()
    natureViewPos.copy(camera.position)
    scratch.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    scratch.frustum.setFromProjectionMatrix(scratch.m)
    const { frustum, box } = scratch
    const visible = (x0: number, z0: number, size: number) => {
      box.min.set(x0, -HEIGHT_BOUND, z0)
      box.max.set(x0 + size, HEIGHT_BOUND, z0 + size)
      return frustum.intersectsBox(box)
    }
    selectTerrainNodes(cfg, camera.position.x, camera.position.z, shadowRadius, visible, selection)

    const nCount = Math.min(selection.nearCount, MAX_NODES)
    const fCount = Math.min(selection.farCount, MAX_NODES)
    const nArr = near.nodes.array as Float32Array
    nArr.set(selection.near.subarray(0, nCount * 4))
    near.nodes.clearUpdateRanges()
    near.nodes.addUpdateRange(0, nCount * 4)
    near.nodes.needsUpdate = true
    near.geometry.instanceCount = nCount
    nearMesh.visible = nCount > 0

    const fArr = far.nodes.array as Float32Array
    fArr.set(selection.far.subarray(0, fCount * 4))
    far.nodes.clearUpdateRanges()
    far.nodes.addUpdateRange(0, fCount * 4)
    far.nodes.needsUpdate = true
    far.geometry.instanceCount = fCount
    farMesh.visible = fCount > 0

    if (!ready) setReady(true)
  }, FRAME_PRIORITY.streaming)

  useSubsystemReady('terrain', ready)

  return (
    <>
      <primitive object={res.nearMesh} />
      <primitive object={res.farMesh} />
    </>
  )
}

import { DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedMesh, type Camera } from 'three'
import type { QualityPreset } from '../../config/quality'
import { CELL_COUNT, CELL_SIZE, CHUNK_SIZE, CELL_XZ, chunkFromKey, chunksWithin, rectMinDistance } from '../../systems/terrain/chunks'
import { plantCutDistance, type ChunkPlants } from '../../systems/terrain/scatter'
import { SPECIES, SPECIES_COUNT } from '../../systems/terrain/species'
import { natureFade } from '../../systems/terrain/natureUniforms'
import { speciesGeometry, type Lod } from './geometry'
import { createFlowerMaterial, type FlowerFade } from './flowerMaterial'

/**
 * Flower streaming and LOD.
 *
 * Chunks (32 m) around the camera are scattered in a Web Worker (deterministic). The
 * main thread keeps three instanced meshes per species — one per level of detail —
 * shared by every chunk (27 draw calls in total, independent of the view distance):
 *
 *   LOD0  0 … ~9 m      full detail, casts shadows        (near update, ~0.3 ms)
 *   LOD1  ~9 … ~32 m    reduced detail                     (near update)
 *   LOD2  ~32 m … far   minimal "brush stroke" plants      (far update, rare)
 *
 * The near update re-assigns plants within LOD1 range whenever the camera moved half
 * a metre; the far update rebuilds the LOD2 buffers when the camera moved 10 m or new
 * chunks arrived. Plants thin out with distance at a constant on-screen density: each
 * plant has a visibility distance derived from its seed (`plantCutDistance`, mirrored
 * exactly in the vertex shader, which shrinks plants smoothly to their root before
 * that distance). Plants sorted by seed inside each 8 m cell let the CPU stop scanning
 * a cell as soon as the remaining plants are invisible.
 */
interface LodSlot {
  mesh: InstancedMesh
  capacity: number
  count: number
}

interface Settings {
  lod0End: number
  nearEnd: number
  thinStart: number
  thinExp: number
  fadeEnd: number
  loadRadius: number
  density: number
}

function settingsFor(q: QualityPreset): Settings {
  const fadeEnd = q.flowerDistance
  // full-detail plants only right around the feet: beyond ~6 m LOD1 is indistinguishable
  const lod0End = Math.min(8, Math.max(4.5, fadeEnd * 0.038))
  const nearEnd = Math.max(18, fadeEnd * 0.23)
  return {
    lod0End,
    nearEnd,
    thinStart: Math.max(lod0End + 2, fadeEnd * 0.08),
    thinExp: 0.62,
    fadeEnd,
    loadRadius: fadeEnd + 8,
    density: q.flowerDensity,
  }
}

const NEAR_MOVE = 0.5
const NEAR_INTERVAL = 0.35
const FAR_MOVE = 10
const FAR_MARGIN = 12
const MAX_IN_FLIGHT = 6

export class FlowerStreamer {
  readonly group = new Group()
  readonly settings: Settings
  private readonly quality: QualityPreset
  private readonly chunks = new Map<number, ChunkPlants>()
  private readonly pending = new Set<number>()
  private readonly workers: Worker[] = []
  private nextWorker = 0
  private requestId = 0
  private readonly slots: LodSlot[][] = [] // [lod][species]
  private readonly sets: { dispose: () => void }[] = []
  private nearX = Number.NaN
  private nearZ = Number.NaN
  private nearTimer = 0
  private farX = Number.NaN
  private farZ = Number.NaN
  private farDirty = true
  private lastScale = 1
  private wanted: number[] = []
  private disposed = false
  /** true once the chunks around the camera are in and the buffers were built */
  ready = false

  constructor(quality: QualityPreset) {
    this.quality = quality
    this.settings = settingsFor(quality)
    this.group.name = 'flowers'
    const s = this.settings
    natureFade.set(s.lod0End, s.nearEnd, s.fadeEnd, quality.grassDistance)
    const fades: Record<Lod, FlowerFade> = {
      0: { fadeIn: 0, thinStart: s.thinStart, fadeEnd: 1e4, thin: s.thinExp },
      1: { fadeIn: 0, thinStart: s.thinStart, fadeEnd: s.nearEnd, thin: s.thinExp },
      2: { fadeIn: s.nearEnd, thinStart: s.thinStart, fadeEnd: s.fadeEnd, thin: s.thinExp },
    }
    for (const lod of [0, 1, 2] as Lod[]) {
      const row: LodSlot[] = []
      for (let sp = 0; sp < SPECIES_COUNT; sp++) {
        const species = SPECIES[sp]
        const refHeight = (species.height[0] + species.height[1]) / 2
        const set = createFlowerMaterial({ species, refHeight, fade: fades[lod] })
        this.sets.push(set)
        const slot = this.createSlot(sp, lod, lod === 0 ? 1024 : lod === 1 ? 4096 : 4096, set)
        row.push(slot)
      }
      this.slots.push(row)
    }
    const workerCount = Math.max(1, Math.min(3, (navigator.hardwareConcurrency ?? 4) - 2))
    for (let i = 0; i < workerCount; i++) {
      const w = new Worker(new URL('./scatter.worker.ts', import.meta.url), { type: 'module' })
      w.onmessage = (ev) => this.onChunk(ev.data)
      this.workers.push(w)
    }
  }

  private createSlot(sp: number, lod: Lod, capacity: number, set: ReturnType<typeof createFlowerMaterial>): LodSlot {
    const mesh = new InstancedMesh(speciesGeometry(sp, lod), set.material, capacity)
    mesh.name = `flower-${SPECIES[sp].name}-lod${lod}`
    mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    mesh.instanceColor.setUsage(DynamicDrawUsage)
    mesh.count = 0
    mesh.frustumCulled = false
    mesh.customDepthMaterial = set.depthMaterial
    mesh.castShadow = this.quality.shadows && lod === 0
    mesh.receiveShadow = this.quality.shadows
    this.group.add(mesh)
    return { mesh, capacity, count: 0 }
  }

  private ensureCapacity(slot: LodSlot, needed: number): void {
    if (needed <= slot.capacity) return
    const capacity = Math.ceil(needed * 1.5)
    const old = slot.mesh
    const mesh = new InstancedMesh(old.geometry, old.material, capacity)
    mesh.name = old.name
    mesh.instanceMatrix.setUsage(DynamicDrawUsage)
    mesh.instanceColor = new InstancedBufferAttribute(new Float32Array(capacity * 3), 3)
    mesh.instanceColor.setUsage(DynamicDrawUsage)
    mesh.frustumCulled = false
    mesh.customDepthMaterial = old.customDepthMaterial
    mesh.castShadow = old.castShadow
    mesh.receiveShadow = old.receiveShadow
    this.group.remove(old)
    old.dispose() // releases only the per-mesh instance buffers (geometry/material are shared)
    this.group.add(mesh)
    slot.mesh = mesh
    slot.capacity = capacity
  }

  private onChunk(data: ChunkPlants & { type: string }): void {
    if (this.disposed) return
    const key = (data.cx + 32768) * 65536 + (data.cz + 32768)
    this.pending.delete(key)
    this.chunks.set(key, {
      cx: data.cx,
      cz: data.cz,
      count: data.count,
      species: data.species,
      matrices: data.matrices,
      colors: data.colors,
      seeds: data.seeds,
      cellStart: data.cellStart,
    })
    this.farDirty = true
    this.nearX = Number.NaN // force a near refresh
  }

  private requestChunks(px: number, pz: number): void {
    const s = this.settings
    chunksWithin(px, pz, s.loadRadius, this.wanted)
    for (const key of this.wanted) {
      if (this.pending.size >= MAX_IN_FLIGHT) break
      if (this.chunks.has(key) || this.pending.has(key)) continue
      const [cx, cz] = chunkFromKey(key)
      this.pending.add(key)
      const w = this.workers[this.nextWorker++ % this.workers.length]
      w.postMessage({ type: 'scatter', id: this.requestId++, cx, cz, density: s.density })
    }
    // unload chunks well outside the radius
    const unload = s.loadRadius + 48
    for (const [key, c] of this.chunks) {
      const x0 = c.cx * CHUNK_SIZE
      const z0 = c.cz * CHUNK_SIZE
      if (rectMinDistance(px, pz, x0, z0, x0 + CHUNK_SIZE, z0 + CHUNK_SIZE) > unload) {
        this.chunks.delete(key)
        this.farDirty = true
      }
    }
  }

  /** Called every frame with the main camera. */
  update(camera: Camera, dt: number, distanceScale: number): void {
    const px = camera.position.x
    const pz = camera.position.z
    this.requestChunks(px, pz)
    if (Math.abs(distanceScale - this.lastScale) > 1e-3) {
      this.lastScale = distanceScale
      this.farDirty = true
      this.nearX = Number.NaN
    }
    this.nearTimer += dt
    const movedNear = Number.isNaN(this.nearX) || Math.hypot(px - this.nearX, pz - this.nearZ) > NEAR_MOVE
    if (movedNear || this.nearTimer > NEAR_INTERVAL) {
      this.nearTimer = 0
      this.nearX = px
      this.nearZ = pz
      this.rebuildNear(px, pz, distanceScale)
    }
    const movedFar = Number.isNaN(this.farX) || Math.hypot(px - this.farX, pz - this.farZ) > FAR_MOVE
    if (movedFar || this.farDirty) {
      this.farDirty = false
      this.farX = px
      this.farZ = pz
      this.rebuildFar(px, pz, distanceScale)
    }
    if (!this.ready) {
      // ready when every chunk within the LOD1 range (+ one chunk) is loaded
      const need = chunksWithin(px, pz, this.settings.nearEnd + CHUNK_SIZE)
      this.ready = need.every((k) => this.chunks.has(k))
    }
  }

  private rebuildNear(px: number, pz: number, scale: number): void {
    const s = this.settings
    const counts0 = new Array<number>(SPECIES_COUNT).fill(0)
    const counts1 = new Array<number>(SPECIES_COUNT).fill(0)
    const radius = s.nearEnd + 1
    const lod0 = this.slots[0]
    const lod1 = this.slots[1]
    // two passes would avoid over-allocation; capacity growth handles rare spikes
    for (const c of this.chunks.values()) {
      const x0 = c.cx * CHUNK_SIZE
      const z0 = c.cz * CHUNK_SIZE
      if (rectMinDistance(px, pz, x0, z0, x0 + CHUNK_SIZE, z0 + CHUNK_SIZE) > radius) continue
      for (let cell = 0; cell < CELL_COUNT; cell++) {
        const [ix, iz] = CELL_XZ[cell]
        const cx0 = x0 + ix * CELL_SIZE
        const cz0 = z0 + iz * CELL_SIZE
        const dMin = rectMinDistance(px, pz, cx0, cz0, cx0 + CELL_SIZE, cz0 + CELL_SIZE)
        if (dMin > radius) continue
        const end = c.cellStart[cell + 1]
        for (let p = c.cellStart[cell]; p < end; p++) {
          const seed = c.seeds[p]
          const cut = plantCutDistance(seed, s.thinStart, s.fadeEnd, s.thinExp) * scale
          if (cut < dMin) break // sorted by seed: every later plant is invisible too
          const m = p * 16
          const dx = c.matrices[m + 12] - px
          const dz = c.matrices[m + 14] - pz
          const d = Math.sqrt(dx * dx + dz * dz)
          if (d > cut || d > radius) continue
          const sp = c.species[p]
          const lod0End = s.lod0End * (0.8 + 0.4 * seed)
          if (d < lod0End) {
            this.push(lod0[sp], counts0[sp]++, c, p)
          } else {
            this.push(lod1[sp], counts1[sp]++, c, p)
          }
        }
      }
    }
    for (let sp = 0; sp < SPECIES_COUNT; sp++) {
      this.commit(lod0[sp], counts0[sp])
      this.commit(lod1[sp], counts1[sp])
    }
  }

  private rebuildFar(px: number, pz: number, scale: number): void {
    const s = this.settings
    const counts = new Array<number>(SPECIES_COUNT).fill(0)
    const lod2 = this.slots[2]
    const innerHidden = s.nearEnd - 5 - FAR_MARGIN
    for (const c of this.chunks.values()) {
      const x0 = c.cx * CHUNK_SIZE
      const z0 = c.cz * CHUNK_SIZE
      for (let cell = 0; cell < CELL_COUNT; cell++) {
        const [ix, iz] = CELL_XZ[cell]
        const cx0 = x0 + ix * CELL_SIZE
        const cz0 = z0 + iz * CELL_SIZE
        // cells that stay inside the LOD1 range during the next FAR_MOVE metres are skipped
        const dx = Math.max(Math.abs(px - cx0), Math.abs(px - (cx0 + CELL_SIZE)))
        const dz = Math.max(Math.abs(pz - cz0), Math.abs(pz - (cz0 + CELL_SIZE)))
        if (Math.sqrt(dx * dx + dz * dz) < innerHidden) continue
        const dMin = rectMinDistance(px, pz, cx0, cz0, cx0 + CELL_SIZE, cz0 + CELL_SIZE) - FAR_MARGIN
        if (dMin > s.fadeEnd * scale) continue
        const end = c.cellStart[cell + 1]
        for (let p = c.cellStart[cell]; p < end; p++) {
          const cut = plantCutDistance(c.seeds[p], s.thinStart, s.fadeEnd, s.thinExp) * scale
          if (cut < dMin) break
          if (cut < s.nearEnd - 5) continue // never visible in the LOD2 band
          const sp = c.species[p]
          this.push(lod2[sp], counts[sp]++, c, p)
        }
      }
    }
    for (let sp = 0; sp < SPECIES_COUNT; sp++) this.commit(lod2[sp], counts[sp])
  }

  private push(slot: LodSlot, index: number, c: ChunkPlants, p: number): void {
    if (index >= slot.capacity) this.ensureCapacity(slot, index + 1)
    const mesh = slot.mesh
    ;(mesh.instanceMatrix.array as Float32Array).set(c.matrices.subarray(p * 16, p * 16 + 16), index * 16)
    ;(mesh.instanceColor!.array as Float32Array).set(c.colors.subarray(p * 3, p * 3 + 3), index * 3)
  }

  private commit(slot: LodSlot, count: number): void {
    const mesh = slot.mesh
    slot.count = count
    mesh.count = count
    mesh.visible = count > 0
    if (count === 0) return
    mesh.instanceMatrix.clearUpdateRanges()
    mesh.instanceMatrix.addUpdateRange(0, count * 16)
    mesh.instanceMatrix.needsUpdate = true
    const col = mesh.instanceColor!
    col.clearUpdateRanges()
    col.addUpdateRange(0, count * 3)
    col.needsUpdate = true
  }

  /** Instances currently drawn per LOD (for diagnostics). */
  stats(): [number, number, number] {
    const sum = (lod: number) => this.slots[lod].reduce((a, s) => a + s.count, 0)
    return [sum(0), sum(1), sum(2)]
  }

  dispose(): void {
    this.disposed = true
    for (const w of this.workers) w.terminate()
    for (const row of this.slots) for (const slot of row) slot.mesh.dispose()
    for (const set of this.sets) set.dispose()
    this.group.clear()
    this.chunks.clear()
  }
}

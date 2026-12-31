import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  BufferGeometry,
  CircleGeometry,
  Color,
  CustomBlending,
  DoubleSide,
  Euler,
  Float32BufferAttribute,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Points,
  Quaternion,
  ShaderMaterial,
  TorusGeometry,
  Vector2,
  Vector3,
  Vector4,
  type Camera,
  type IUniform,
  type WebGLRenderer,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import type { QualityLevel } from '../../config/quality'
import { useQuality } from '../../hooks/useQuality'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { characterState } from '../../systems/character/characterState'
import { AWAKEN_AT, CORRUPT_DURATION, worldCorruptionTime } from '../../systems/character/transform/corruption'
import { environmentState } from '../../systems/lighting/environment'
import { sharedUniforms, withSharedUniforms } from '../../systems/lighting/sharedUniforms'
import { TREE_SITE, terrainHeight } from '../../systems/terrain/heightField'
import { treeHeartbeat } from '../../systems/tree/treeAudio'
import { POND, TREE, TREE_OPEN, smooth01, treeRandom } from '../../systems/tree/treeLayout'
import * as S from '../../systems/tree/treeShaders'
import { getTreeSkeleton, hollowMask, type TreeBranch } from '../../systems/tree/treeSkeleton'
import { resetTreeUniforms, treeRequests, treeUniforms } from '../../systems/tree/treeUniforms'
import { windState } from '../../systems/wind/windState'
import { worldState } from '../../systems/world/worldState'
import { compileForComposer } from '../../utils/warmup'
import { SKY_RENDER_ORDER } from '../atmosphere/skyMaterial'

/**
 * The Tree of Eternity — the Tree of Life in the garden, the Tree of Death in the Inverted
 * World (subsystem "tree"). One permanent tree at a fixed world position (systems/tree).
 *
 * Everything is generated once (deterministic skeleton → a few merged / instanced meshes)
 * and animated on the GPU: corruption, heartbeat energy, wind and the canopy's death are
 * shader functions of a handful of shared uniforms written here once per frame. The
 * corruption follows the character's corruption timeline (worldCorruptionTime), so the tree
 * turns with the character, the sky and the music, wherever the player stands.
 */
const BLOSSOMS: Record<QualityLevel, number> = { low: 3000, medium: 5000, high: 7500, ultra: 10000 }
const VINES: Record<QualityLevel, number> = { low: 120, medium: 200, high: 300, ultra: 400 }
const PETALS: Record<QualityLevel, number> = { low: 900, medium: 1600, high: 2600, ultra: 3600 }

const GOLD = new Color(1.0, 0.72, 0.32)
const CRIMSON = new Color(0.95, 0.05, 0.03)
const HEART_GOLD = new Color(1.0, 0.8, 0.48)
const HEART_RED = new Color(1.0, 0.07, 0.035)

// ---- geometry ---------------------------------------------------------------------------
interface GeoBuf {
  pos: number[]
  nor: number[]
  tree: number[]
  bark: number[]
  idx: number[]
}

const _b = new Vector3()
const _d = new Vector3()

function addTube(g: GeoBuf, br: TreeBranch): void {
  const n = br.pts.length
  if (n < 2) return
  const segs = br.segs
  const base = g.pos.length / 3
  const N = new Vector3()
  const T = new Vector3()
  let along = 0
  for (let i = 0; i < n; i++) {
    T.subVectors(br.pts[Math.min(n - 1, i + 1)], br.pts[Math.max(0, i - 1)])
    if (T.lengthSq() < 1e-10) T.set(0, 1, 0)
    T.normalize()
    if (i === 0) {
      if (Math.abs(T.y) > 0.9) N.set(1, 0, 0)
      else N.set(0, 1, 0)
    } else {
      along += br.pts[i].distanceTo(br.pts[i - 1])
    }
    // parallel transport: no twisting of the bark along the curve
    N.addScaledVector(T, -N.dot(T))
    if (N.lengthSq() < 1e-8) {
      N.set(T.z, 0, -T.x)
      if (N.lengthSq() < 1e-8) N.set(1, 0, 0)
    }
    N.normalize()
    _b.crossVectors(T, N).normalize()
    const r = br.radii[i]
    const p = br.pts[i]
    for (let j = 0; j <= segs; j++) {
      const ang = (j / segs) * Math.PI * 2
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      _d.set(N.x * ca + _b.x * sa, N.y * ca + _b.y * sa, N.z * ca + _b.z * sa)
      const ridge = 1 + 0.07 * Math.sin(ang * 6 + i * 0.37 + br.seed * 20) + 0.035 * Math.sin(ang * 13 + along * 0.11 + br.seed * 40)
      let x = p.x + _d.x * r * ridge
      const y = p.y + _d.y * r * ridge
      let z = p.z + _d.z * r * ridge
      if (br.kind === 0) {
        // the hollow opening at the base: the trunk recedes round the heart
        const m = hollowMask(x, y, z)
        if (m > 0) {
          const k = 1 - 0.56 * m
          x *= k
          z *= k
        }
      }
      g.pos.push(x, y, z)
      g.nor.push(_d.x, _d.y, _d.z)
      g.tree.push(br.order[i], br.kind, br.flow[i], br.seed)
      g.bark.push((j / segs) * Math.PI * 2 * r, along)
    }
  }
  const row = segs + 1
  for (let i = 0; i < n - 1; i++) {
    for (let j = 0; j < segs; j++) {
      const a = base + i * row + j
      const c = a + row
      g.idx.push(a, a + 1, c, a + 1, c + 1, c)
    }
  }
}

function woodGeometry(branches: TreeBranch[]): BufferGeometry {
  const g: GeoBuf = { pos: [], nor: [], tree: [], bark: [], idx: [] }
  for (const b of branches) addTube(g, b)
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(g.pos, 3))
  geo.setAttribute('normal', new Float32BufferAttribute(g.nor, 3))
  geo.setAttribute('aTree', new Float32BufferAttribute(g.tree, 4))
  geo.setAttribute('aBark', new Float32BufferAttribute(g.bark, 2))
  geo.setIndex(g.idx)
  geo.computeBoundingSphere()
  if (geo.boundingSphere) geo.boundingSphere.radius += 12
  return geo
}

/** three crossed blossom cards (unit size) */
function sprigGeometry(): BufferGeometry {
  const pos: number[] = []
  const nor: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  const q = new Quaternion()
  const e = new Euler()
  const v = new Vector3()
  const cards: [number, number, number][] = [
    [0, 0, 0.35],
    [Math.PI / 3, 0.5, -0.3],
    [(2 * Math.PI) / 3, -0.45, 0.2],
  ]
  const corners: [number, number][] = [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ]
  for (const [yaw, tilt, roll] of cards) {
    q.setFromEuler(e.set(tilt, yaw, roll))
    const base = pos.length / 3
    for (const [x, y] of corners) {
      v.set(x, y, 0).applyQuaternion(q)
      pos.push(v.x, v.y, v.z)
      nor.push(0, 1, 0)
      uv.push(x + 0.5, y + 0.5)
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('normal', new Float32BufferAttribute(nor, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  geo.setIndex(idx)
  return geo
}

/** two crossed ribbons hanging from y = 0 down to y = -1 */
function vineGeometry(): BufferGeometry {
  const SEG = 24
  const pos: number[] = []
  const nor: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  for (let r = 0; r < 2; r++) {
    const base = pos.length / 3
    for (let k = 0; k <= SEG; k++) {
      const y = -k / SEG
      const w = 0.5 * (1 - 0.6 * (k / SEG))
      for (const side of [-1, 1]) {
        if (r === 0) {
          pos.push(side * w, y, 0)
          nor.push(0, 0, 1)
        } else {
          pos.push(0, y, side * w)
          nor.push(1, 0, 0)
        }
        uv.push(side > 0 ? 1 : 0, k / SEG)
      }
    }
    for (let k = 0; k < SEG; k++) {
      const a = base + k * 2
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
    }
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('normal', new Float32BufferAttribute(nor, 3))
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  geo.setIndex(idx)
  return geo
}

/** faceted bi-pyramid crystal (flat normals) */
function crystalGeometry(height: number, radius: number, sides: number, rnd: () => number): BufferGeometry {
  const top = new Vector3(0, height * 0.5, 0)
  const bot = new Vector3(0, -height * 0.5, 0)
  const ring: Vector3[] = []
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2
    const rr = radius * (0.85 + 0.3 * rnd())
    ring.push(new Vector3(Math.cos(a) * rr, (rnd() - 0.5) * height * 0.16, Math.sin(a) * rr))
  }
  const pos: number[] = []
  const push = (v: Vector3) => pos.push(v.x, v.y, v.z)
  for (let i = 0; i < sides; i++) {
    const a = ring[i]
    const b = ring[(i + 1) % sides]
    push(top)
    push(b)
    push(a)
    push(bot)
    push(a)
    push(b)
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.computeVertexNormals()
  return geo
}

/** ground-hugging mist ring round the roots (world space) */
function mistGeometry(): BufferGeometry {
  const RINGS = 14
  const SEGS = 72
  const R0 = 28
  const R1 = 185
  const pos: number[] = []
  const ms: number[] = []
  const idx: number[] = []
  for (let i = 0; i <= RINGS; i++) {
    const t = i / RINGS
    const r = R0 + (R1 - R0) * t
    for (let j = 0; j <= SEGS; j++) {
      const a = (j / SEGS) * Math.PI * 2
      const x = TREE.x + Math.cos(a) * r
      const z = TREE.z + Math.sin(a) * r
      let y = terrainHeight(x, z)
      if (Math.hypot(x - POND.x, z - POND.z) < POND.radius) y = Math.max(y, TREE_SITE.water)
      pos.push(x, y + 1.0, z)
      ms.push(t)
    }
  }
  const row = SEGS + 1
  for (let i = 0; i < RINGS; i++) {
    for (let j = 0; j < SEGS; j++) {
      const a = i * row + j
      idx.push(a, a + row, a + 1, a + 1, a + row, a + row + 1)
    }
  }
  const geo = new BufferGeometry()
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geo.setAttribute('aMs', new Float32BufferAttribute(ms, 1))
  geo.setIndex(idx)
  geo.computeBoundingSphere()
  return geo
}

function blended(name: string, vertexShader: string, fragmentShader: string, own: Record<string, IUniform>): ShaderMaterial {
  return new ShaderMaterial({
    name,
    vertexShader,
    fragmentShader,
    uniforms: withSharedUniforms(own),
    // premultiplied blending, not `transparent` (keeps N8AO out of its costly mode)
    transparent: false,
    depthWrite: false,
    depthTest: true,
    side: DoubleSide,
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcAlphaFactor,
    blendSrcAlpha: OneFactor,
    blendDstAlpha: OneMinusSrcAlphaFactor,
  })
}

// ---- assembly + director ----------------------------------------------------------------
interface TreeRuntime {
  root: Group
  update(dt: number, camera: Camera, gl: WebGLRenderer): void
  dispose(): void
}

function buildTree(level: QualityLevel): TreeRuntime {
  const sk = getTreeSkeleton()
  const rnd = treeRandom(TREE.seed + 101)
  const root = new Group()
  root.name = 'tree-of-eternity'
  const geometries: BufferGeometry[] = []
  const disposers: (() => void)[] = []
  const base = new Vector3(TREE.x, TREE_SITE.ground, TREE.z)

  // wood: trunk, limbs, branches and roots in one mesh; twigs in another (distance LOD)
  const wood = createGardenMaterial({
    name: 'tree-wood',
    params: { color: 0xffffff, roughness: 0.9, metalness: 0 },
    vertexPars: S.WOOD_VERTEX_PARS,
    vertexObject: S.WOOD_VERTEX_OBJECT,
    vertexWorld: S.WOOD_VERTEX_WORLD,
    fragmentPars: S.WOOD_FRAGMENT_PARS,
    fragmentColor: S.WOOD_FRAGMENT_COLOR,
    fragmentNormal: S.WOOD_FRAGMENT_NORMAL,
  })
  disposers.push(wood.dispose)
  const woodGeo = woodGeometry(sk.wood)
  geometries.push(woodGeo)
  const woodMesh = new Mesh(woodGeo, wood.material)
  woodMesh.name = 'tree-wood'
  woodMesh.position.copy(base)
  woodMesh.customDepthMaterial = wood.depthMaterial
  woodMesh.castShadow = true
  woodMesh.receiveShadow = true
  root.add(woodMesh)

  const twigGeo = woodGeometry(sk.twigs)
  geometries.push(twigGeo)
  const twigMesh = new Mesh(twigGeo, wood.material)
  twigMesh.name = 'tree-twigs'
  twigMesh.position.copy(base)
  twigMesh.receiveShadow = true
  root.add(twigMesh)

  // the flowering canopy: instanced sprigs round the twig and branch tips
  const blossomUniforms = { uBlLod: { value: 1 } }
  const blossomMat = createGardenMaterial({
    name: 'tree-blossom',
    lighting: 'lambert',
    params: { color: 0xffffff, side: DoubleSide },
    translucency: 0.9,
    dew: 0.5,
    uniforms: blossomUniforms,
    vertexPars: S.BLOSSOM_VERTEX_PARS,
    vertexObject: S.BLOSSOM_VERTEX_OBJECT,
    vertexWorld: S.BLOSSOM_VERTEX_WORLD,
    fragmentPars: S.BLOSSOM_FRAGMENT_PARS,
    fragmentColor: S.BLOSSOM_FRAGMENT_COLOR,
    fragmentNormal: S.BLOSSOM_FRAGMENT_NORMAL,
  })
  disposers.push(blossomMat.dispose)
  const sprig = sprigGeometry()
  geometries.push(sprig)
  const nBlossom = BLOSSOMS[level] ?? 7500
  const blossomData = new Float32Array(nBlossom * 4)
  const blossoms = new InstancedMesh(sprig, blossomMat.material, nBlossom)
  blossoms.name = 'tree-blossoms'
  {
    const m = new Matrix4()
    const q = new Quaternion()
    const e = new Euler()
    const s = new Vector3()
    const p = new Vector3()
    const col = new Color()
    const A = sk.anchors.length
    const gauss = () => rnd() + rnd() + rnd() - 1.5
    for (let i = 0; i < nBlossom; i++) {
      const a = sk.anchors[(i * 7919) % A]
      p.set(a.p.x + gauss() * 14, a.p.y + gauss() * 8, a.p.z + gauss() * 14)
      q.setFromEuler(e.set(rnd() * Math.PI, rnd() * Math.PI * 2, rnd() * Math.PI))
      const sc = 3.2 + rnd() * 2.8
      m.compose(p, q, s.set(sc, sc, sc))
      blossoms.setMatrixAt(i, m)
      const r = rnd()
      const leaf = r > 0.9
      if (leaf) col.setRGB(0.12, 0.45, 0.2)
      else if (r < 0.4) col.setRGB(1.0, 0.55, 0.68)
      else if (r < 0.62) col.setRGB(0.95, 0.92, 0.93)
      else if (r < 0.77) col.setRGB(0.72, 0.6, 0.95)
      else if (r < 0.85) col.setRGB(0.5, 0.68, 1.0)
      else col.setRGB(1.0, 0.78, 0.38)
      blossoms.setColorAt(i, col)
      blossomData[i * 4] = rnd()
      blossomData[i * 4 + 1] = leaf ? 1 : 0
      blossomData[i * 4 + 2] = a.h
      blossomData[i * 4 + 3] = rnd()
    }
  }
  sprig.setAttribute('aBlossom', new InstancedBufferAttribute(blossomData, 4))
  blossoms.instanceMatrix.needsUpdate = true
  if (blossoms.instanceColor) blossoms.instanceColor.needsUpdate = true
  blossoms.position.copy(base)
  blossoms.computeBoundingSphere()
  if (blossoms.boundingSphere) blossoms.boundingSphere.radius += 45
  blossoms.castShadow = false
  blossoms.receiveShadow = true
  root.add(blossoms)

  // hanging vines with luminous golden buds
  const vineMat = createGardenMaterial({
    name: 'tree-vine',
    lighting: 'lambert',
    params: { color: 0xffffff, side: DoubleSide },
    translucency: 0.5,
    vertexPars: S.VINE_VERTEX_PARS,
    vertexWorld: S.VINE_VERTEX_WORLD,
    fragmentPars: S.VINE_FRAGMENT_PARS,
    fragmentColor: S.VINE_FRAGMENT_COLOR,
  })
  disposers.push(vineMat.dispose)
  const vineGeo = vineGeometry()
  geometries.push(vineGeo)
  const nVine = Math.min(VINES[level] ?? 300, sk.vines.length)
  const vineData = new Float32Array(Math.max(1, nVine) * 2)
  const vines = new InstancedMesh(vineGeo, vineMat.material, Math.max(1, nVine))
  vines.name = 'tree-vines'
  {
    const m = new Matrix4()
    const q = new Quaternion()
    const s = new Vector3()
    for (let i = 0; i < nVine; i++) {
      const v = sk.vines[i]
      const w = 0.4 + rnd() * 0.3
      m.compose(v.p, q, s.set(w, v.length, w))
      vines.setMatrixAt(i, m)
      vineData[i * 2] = rnd()
      vineData[i * 2 + 1] = rnd()
    }
    vines.count = nVine
  }
  vineGeo.setAttribute('aVine', new InstancedBufferAttribute(vineData, 2))
  vines.instanceMatrix.needsUpdate = true
  vines.position.copy(base)
  vines.computeBoundingSphere()
  if (vines.boundingSphere) vines.boundingSphere.radius += 20
  root.add(vines)

  // the heart crystal, its floating shards and rings
  const heartU = { uHtBeat: { value: 0 }, uHtFlicker: { value: 0 } }
  const heartMat = new ShaderMaterial({
    name: 'tree-heart',
    vertexShader: S.HEART_VERTEX,
    fragmentShader: S.HEART_FRAGMENT,
    uniforms: withSharedUniforms(heartU),
  })
  const heartGroup = new Group()
  heartGroup.name = 'tree-heart'
  const heartGeo = crystalGeometry(10, 3.2, 8, rnd)
  const shardGeo = crystalGeometry(2.4, 0.7, 5, rnd)
  geometries.push(heartGeo, shardGeo)
  const heart = new Mesh(heartGeo, heartMat)
  heartGroup.add(heart)
  const shards: Mesh[] = []
  for (let i = 0; i < 6; i++) {
    const sh = new Mesh(shardGeo, heartMat)
    sh.scale.setScalar(0.6 + rnd() * 0.7)
    heartGroup.add(sh)
    shards.push(sh)
  }
  const ringMat = blended('tree-heart-rings', S.RING_VERTEX, S.RING_FRAGMENT, heartU)
  const rings: Mesh[] = []
  for (const [r, tube] of [
    [9.5, 0.09],
    [11.5, 0.07],
    [13.8, 0.06],
  ] as [number, number][]) {
    const g = new TorusGeometry(r, tube, 6, 160)
    geometries.push(g)
    const ring = new Mesh(g, ringMat)
    ring.renderOrder = SKY_RENDER_ORDER + 18
    ring.rotation.set(rnd() * Math.PI, rnd() * Math.PI, 0)
    heartGroup.add(ring)
    rings.push(ring)
  }
  root.add(heartGroup)

  // the celestial pond / black mirror
  const rippleSlots = [new Vector4(), new Vector4(), new Vector4(), new Vector4()]
  const waterMat = blended('tree-pond', S.WATER_VERTEX, S.WATER_FRAGMENT, { uPdRipple: { value: rippleSlots } })
  waterMat.side = FrontSide
  const waterGeo = new CircleGeometry(POND.radius * 1.02, 72)
  waterGeo.rotateX(-Math.PI / 2)
  geometries.push(waterGeo)
  const water = new Mesh(waterGeo, waterMat)
  water.name = 'tree-pond'
  water.position.set(POND.x, TREE_SITE.water, POND.z)
  water.renderOrder = SKY_RENDER_ORDER + 12
  root.add(water)

  // mist round the roots (pale gold at dawn, crawling black fog in the Tree of Death)
  const mistU = { uMsPush: { value: 0 } }
  const mistMat = blended('tree-mist', S.MIST_VERTEX, S.MIST_FRAGMENT, mistU)
  const mistGeo = mistGeometry()
  geometries.push(mistGeo)
  const mist = new Mesh(mistGeo, mistMat)
  mist.name = 'tree-mist'
  mist.renderOrder = SKY_RENDER_ORDER + 14
  root.add(mist)

  // falling petals / rising ash, golden dust / embers, pollen / spores (camera-local pool)
  const nPetal = PETALS[level] ?? 2600
  const petalGeo = new BufferGeometry()
  const seeds = new Float32Array(nPetal * 4)
  for (let i = 0; i < nPetal; i++) {
    seeds[i * 4] = rnd()
    seeds[i * 4 + 1] = rnd()
    seeds[i * 4 + 2] = rnd()
    seeds[i * 4 + 3] = (i + 0.5) / nPetal
  }
  petalGeo.setAttribute('position', new Float32BufferAttribute(new Float32Array(nPetal * 3), 3))
  petalGeo.setAttribute('aSeed', new Float32BufferAttribute(seeds, 4))
  geometries.push(petalGeo)
  const petalU = {
    uTpCam: { value: new Vector3() },
    uTpDrift: { value: new Vector2() },
    uTpFall: { value: 0 },
    uTpPixel: { value: 600 },
    uTpCount: { value: 1 },
  }
  const petalMat = blended('tree-petals', S.PETAL_VERTEX, S.PETAL_FRAGMENT, petalU)
  const petals = new Points(petalGeo, petalMat)
  petals.name = 'tree-petals'
  petals.frustumCulled = false
  petals.renderOrder = SKY_RENDER_ORDER + 16
  root.add(petals)

  disposers.push(
    () => heartMat.dispose(),
    () => ringMat.dispose(),
    () => waterMat.dispose(),
    () => mistMat.dispose(),
    () => petalMat.dispose(),
  )

  // ---- director state
  const beatRnd = treeRandom(TREE.seed + 7)
  let clock = 0
  let nextBeat = 3
  let beatT0 = -100
  let beatStrength = 0
  let beatDeath = false
  let prevP = -1
  let breathT0 = -1
  let nextBreath = -1
  let breathBeat = false
  let fallClock = 0
  let rippleIndex = 0
  let rippleTimer = 0
  const heartPos = new Vector3()
  const camXZ = new Vector2()
  const size = new Vector2()
  const AWAKEN_P = AWAKEN_AT / CORRUPT_DURATION

  const triggerBeat = (strength: number, death: boolean, camera: Camera) => {
    beatT0 = clock
    beatStrength = strength
    beatDeath = death
    treeHeartbeat(death, strength, camera.position.distanceTo(heartPos))
  }

  const update = (delta: number, camera: Camera, gl: WebGLRenderer) => {
    const dt = Math.min(Math.max(delta, 0), 0.1)
    clock += dt
    const p = Math.min(1, Math.max(0, worldCorruptionTime(worldState.from, worldState.t) / CORRUPT_DURATION))
    const night = 1 - environmentState.dayFactor
    camXZ.set(camera.position.x - TREE.x, camera.position.z - TREE.z)
    const dCam = camXZ.length()

    // heartbeats: the awakening beat in sync with the character, then a slow rhythm
    if (prevP >= 0 && prevP < AWAKEN_P && p >= AWAKEN_P) triggerBeat(1.5, true, camera)
    if (prevP > 0.15 && p <= 0.15 && worldState.transitioning) triggerBeat(1.2, false, camera)
    prevP = p
    // the chapel's bell (and its midnight strikes) wake the heart
    if (treeRequests.beat > 0) {
      triggerBeat(Math.min(1.6, treeRequests.beat), p > 0.5, camera)
      treeRequests.beat = 0
    }
    if (!worldState.transitioning) {
      if (clock >= nextBeat) {
        const death = p > 0.5
        triggerBeat(death ? 1 : 0.75, death, camera)
        nextBeat = clock + (death ? 8 + beatRnd() * 7 : 12 + beatRnd() * 8)
      }
    } else {
      nextBeat = Math.max(nextBeat, clock + 5)
    }

    // the Tree of Death breathes now and then while the player is near
    let breath = 0
    if (p > 0.999 && !worldState.transitioning && dCam < 500) {
      if (nextBreath < 0) nextBreath = clock + 40 + beatRnd() * 40
      if (breathT0 < 0 && clock >= nextBreath) {
        breathT0 = clock
        breathBeat = false
      }
    } else {
      breathT0 = -1
    }
    if (breathT0 >= 0) {
      const tb = clock - breathT0
      if (tb > 9) {
        breathT0 = -1
        nextBreath = clock + 70 + beatRnd() * 70
      } else {
        breath = Math.sin((Math.PI * tb) / 9) ** 2
        if (!breathBeat && tb > 5.2) {
          breathBeat = true
          triggerBeat(1.6, true, camera)
        }
      }
    }

    // beat envelope: the crystal gathers light (life) or contracts (death), then the ring
    const tau = clock - beatT0
    const pre = beatDeath ? 0.35 : 1.2
    let glow = 0
    if (tau >= 0 && tau < 14) glow = (tau < pre ? smooth01(0, pre, tau) : Math.exp(-(tau - pre) * 1.4)) * beatStrength
    const ringR = tau > pre ? (tau - pre) * (beatDeath ? 130 : 95) : 0
    let ringAmp = 0
    if (tau > pre && ringR < 1400) ringAmp = beatStrength * Math.exp(-ringR / 700) * (1 - smooth01(900, 1400, ringR)) * (beatDeath ? 1.1 : 0.8)

    // heart: floating, slowly turning; flickers in the silence, contracts in death
    const flicker = p > 0.01 && p < 0.45 ? (0.5 + 0.5 * Math.sin(clock * 23 + Math.sin(clock * 7) * 3)) * smooth01(0.01, 0.1, p) * (1 - smooth01(0.3, 0.45, p)) : 0
    const deathK = smooth01(0.55, 0.78, p)
    const bob = Math.sin(clock * 0.35) * 1.1 * (1 - deathK) + (Math.sin(clock * 0.9) * 0.6 + Math.sin(clock * 2.3) * 0.25) * deathK
    heartPos.set(TREE.x + TREE_OPEN.x * TREE.heartOffset, TREE_SITE.ground + TREE.heartHeight + bob, TREE.z + TREE_OPEN.z * TREE.heartOffset)
    heartGroup.position.copy(heartPos)
    heart.rotation.y += dt * (0.12 + 0.2 * deathK * Math.abs(Math.sin(clock * 0.4)))
    const squeeze = beatDeath && tau >= 0 && tau < 3 ? (tau < pre ? smooth01(0, pre, tau) : Math.exp(-(tau - pre) * 3)) * beatStrength : 0
    heart.scale.setScalar(1 + (beatDeath ? -0.07 * squeeze : 0.035 * glow))
    for (let i = 0; i < shards.length; i++) {
      const sh = shards[i]
      const a = clock * 0.18 * (1 + 0.2 * i) + (i * Math.PI * 2) / shards.length + Math.sin(clock * 1.7 + i) * 0.4 * deathK
      const r = 6.5 + 1.2 * Math.sin(i * 1.7) + 2.2 * deathK
      sh.position.set(Math.cos(a) * r, Math.sin(clock * 0.5 + i) * 2 + (i % 2 === 0 ? 1.5 : -1.5), Math.sin(a) * r)
      sh.rotation.x += dt * (0.3 + 0.1 * i)
      sh.rotation.y += dt * 0.5
    }
    for (let i = 0; i < rings.length; i++) {
      const ring = rings[i]
      const k = (1 - 0.7 * deathK) * (i + 1)
      ring.rotation.x += dt * 0.07 * k
      ring.rotation.y += dt * 0.11 * k
    }
    heartU.uHtBeat.value = Math.min(1.5, glow)
    heartU.uHtFlicker.value = flicker
    const heartI = (0.6 + 1.6 * night + 2.5 * glow) * (1 - 0.8 * flicker) * (1 - smooth01(0.15, 0.5, p)) + (0.35 + 2.4 * glow) * smooth01(0.6, 0.8, p)

    // shared uniforms (garden materials and the tree's own shaders)
    const u = treeUniforms
    u.uTreeState.value.set(p, 0.78 * (1 - 0.65 * deathK), Math.min(1.5, glow), breath)
    u.uTreePulse.value.set(ringR, ringAmp, 10 + ringR * 0.03, beatDeath ? 0.7 : 0)
    u.uTreePulseColor.value.copy(beatDeath ? CRIMSON : GOLD)
    u.uTreeHeart.value.set(heartPos.x, heartPos.y, heartPos.z, Math.min(6, heartI))
    u.uTreeHeartColor.value.copy(HEART_GOLD).lerp(HEART_RED, smooth01(0.3, 0.6, p))
    mistU.uMsPush.value = glow * (beatDeath ? 18 : 6)

    // petals slow in the silence, turn to ash and rise; the breath lifts the ash
    const ashK = smooth01(0.35, 0.62, p)
    const slow = smooth01(0.02, 0.2, p) * (1 - smooth01(0.35, 0.5, p))
    const fallSpeed = (1 - 1.55 * ashK) * (1 - 0.75 * slow) - (breath * 0.8 + glow * 0.5) * ashK
    fallClock += dt * fallSpeed
    petalU.uTpFall.value = fallClock
    petalU.uTpDrift.value.x += windState.direction.x * windState.strength * 1.6 * dt * (1 - 0.6 * p)
    petalU.uTpDrift.value.y += windState.direction.y * windState.strength * 1.6 * dt * (1 - 0.6 * p)
    petalU.uTpCam.value.copy(camera.position)
    gl.getDrawingBufferSize(size)
    petalU.uTpPixel.value = camera.projectionMatrix.elements[5] * 0.5 * size.y

    // footsteps in the shallows ripple the water
    rippleTimer -= dt
    const walker = characterState.visible ? characterState.position : camera.position
    const wx = walker.x
    const wz = walker.z
    if (rippleTimer <= 0 && Math.hypot(wx - POND.x, wz - POND.z) < POND.radius * 0.95 && characterState.speed > 0.4 && terrainHeight(wx, wz) < TREE_SITE.water - 0.03) {
      rippleTimer = 0.42
      rippleSlots[rippleIndex].set(wx, wz, sharedUniforms.uTime.value, Math.min(1, characterState.speed / 3))
      rippleIndex = (rippleIndex + 1) % rippleSlots.length
    }

    // distance LOD (the silhouette and the glow always stay)
    const lodK = dCam < 600 ? 1 : dCam < 1600 ? 1 - 0.55 * ((dCam - 600) / 1000) : 0.45
    blossoms.count = Math.max(1, Math.round(nBlossom * lodK))
    blossomUniforms.uBlLod.value = 1 / Math.sqrt(lodK)
    twigMesh.visible = dCam < 1300
    vines.visible = nVine > 0 && dCam < 1200
    heartGroup.visible = dCam < 1800
    petals.visible = dCam < TREE.canopyRadius + 90
    mist.visible = dCam < 2000
    water.visible = dCam < 2400
  }

  return {
    root,
    update,
    dispose() {
      for (const g of geometries) g.dispose()
      for (const d of disposers) d()
      resetTreeUniforms()
    },
  }
}

export default function TreeOfEternity() {
  const quality = useQuality()
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const tree = useMemo(() => buildTree(quality.level), [quality.level])

  useEffect(() => {
    // every program exists before the tree first comes into view (no hitch)
    compileForComposer(gl, tree.root, camera, scene)
    return () => tree.dispose()
  }, [tree, gl, camera, scene])

  useFrame((_, delta) => tree.update(delta, camera, gl), FRAME_PRIORITY.effects)

  useSubsystemReady('tree', true)
  return <primitive object={tree.root} />
}

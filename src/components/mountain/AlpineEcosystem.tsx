import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  IcosahedronGeometry,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Vector3,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import { hash2, hashToUnit, noise2 } from '../../systems/terrain/noise'
import {
  FAR_CELL,
  ROCK_CELL,
  TREE_CELL,
  farTreeInCell,
  rocksInCell,
  treesInCell,
  type RockInstance,
  type TreeInstance,
} from '../../systems/mountain/ecosystem'
import { compileForComposer } from '../../utils/warmup'
import { envTexture } from '../../systems/mountain/groundDetail'
import { FALLS_MID } from '../../systems/mountain/ecosystem'
import { importedTreeMaterial, loadImportedTrees } from './importedTrees'

/**
 * Phase 7A.3 — alpine forests and rock formations on the Celestial Peaks.
 *
 * Deterministic placement (systems/mountain/ecosystem.ts) streamed around the camera in
 * cells, cached per cell, rebuilt only after the camera moves 32 m:
 *   near  < 450 m   five procedural conifer variants (~250–400 triangles each)
 *   far   < 1500 m  one simplified tree per 56 m cell of forest (same mask)
 *   beyond          the terrain paints the same forest mask as canopy colour
 *   rocks < 320 m   six fractured boulder variants, clustered, with fragments
 * One material for all trees, one for all rocks; no shadow casting; bounded counts.
 */

const NEAR_R = 450
const FAR_R = 1500
const FAR_IN = 420
const ROCK_R = 320
const NEAR_MAX = 1400 // per variant
const FAR_MAX = 2600
const ROCK_MAX = 500 // per variant
const CACHE_MAX = 40000

interface Pine {
  crown: number
  whorls: number
  per: number
  droop: number
  gap: number
  start: number
  asym: number
  bend: number
  trunk: number
  col: [number, number, number]
}

const PINES: Pine[] = [
  { crown: 0.24, whorls: 10, per: 5, droop: 0.35, gap: 0.15, start: 0.24, asym: 0, bend: 0.02, trunk: 0.02, col: [0.075, 0.17, 0.09] }, // tall alpine pine
  { crown: 0.3, whorls: 12, per: 6, droop: 0.22, gap: 0.05, start: 0.07, asym: 0, bend: 0.01, trunk: 0.022, col: [0.055, 0.135, 0.075] }, // dense fir
  { crown: 0.17, whorls: 11, per: 5, droop: 0.5, gap: 0.1, start: 0.12, asym: 0, bend: 0.015, trunk: 0.016, col: [0.06, 0.14, 0.13] }, // slender blue-green spruce
  { crown: 0.3, whorls: 6, per: 4, droop: 0.12, gap: 0.2, start: 0.08, asym: 0, bend: 0.03, trunk: 0.025, col: [0.11, 0.23, 0.1] }, // young pine
  { crown: 0.32, whorls: 7, per: 4, droop: 0.08, gap: 0.3, start: 0.3, asym: 0.75, bend: 0.09, trunk: 0.03, col: [0.085, 0.15, 0.1] }, // wind-shaped subalpine pine
  { crown: 0.34, whorls: 5, per: 5, droop: 0.05, gap: 0.25, start: 0.32, asym: 0, bend: 0.04, trunk: 0.03, col: [0.13, 0.24, 0.09] }, // broadleaf (fallback shape)
]

/** a conifer of unit height: tapered, slightly bent trunk + irregular drooping boughs */
function pineGeometry(vi: number, lod: 0 | 1): BufferGeometry {
  const P = PINES[vi]!
  const pos: number[] = []
  const nor: number[] = []
  const col: number[] = []
  const af: number[] = []
  let seed = 977 + vi * 131 + lod * 17
  const rnd = () => hashToUnit(hash2(seed++, 4242))
  const bendX = (t: number) => P.bend * Math.sin(t * 1.6)
  const vert = (x: number, y: number, z: number, nx: number, ny: number, nz: number, c: number[], part: number, r: number) => {
    const l = Math.hypot(nx, ny, nz) || 1
    pos.push(x, y, z)
    nor.push(nx / l, ny / l, nz / l)
    col.push(c[0]!, c[1]!, c[2]!)
    af.push(part, r)
  }
  // trunk
  const seg = lod ? 3 : 5
  const rows = lod ? 1 : 4
  const bark = [0.2, 0.16, 0.13]
  const barkTop = [0.24, 0.2, 0.16]
  for (let j = 0; j < rows; j++) {
    const t0 = (j / rows) * 0.97
    const t1 = ((j + 1) / rows) * 0.97
    const r0 = P.trunk * (1 - t0 * 0.85) * (j === 0 ? 1.25 : 1)
    const r1 = P.trunk * (1 - t1 * 0.85)
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2
      const a1 = ((i + 1) / seg) * Math.PI * 2
      const q = [
        [Math.cos(a0) * r0 + bendX(t0), t0 - 0.03, Math.sin(a0) * r0, a0, bark],
        [Math.cos(a1) * r0 + bendX(t0), t0 - 0.03, Math.sin(a1) * r0, a1, bark],
        [Math.cos(a1) * r1 + bendX(t1), t1, Math.sin(a1) * r1, a1, barkTop],
        [Math.cos(a0) * r1 + bendX(t1), t1, Math.sin(a0) * r1, a0, barkTop],
      ] as const
      for (const k of [0, 2, 1, 0, 3, 2]) {
        const v = q[k]!
        vert(v[0], v[1], v[2], Math.cos(v[3]), 0.1, Math.sin(v[3]), v[4] as number[], 0, 1)
      }
    }
  }
  // boughs: flattened, drooping diamonds radiating from irregular whorls
  const whorls = lod ? Math.ceil(P.whorls * 0.45) : P.whorls
  const per = lod ? Math.max(3, P.per - 2) : P.per
  const windA = rnd() * Math.PI * 2
  for (let w = 0; w < whorls; w++) {
    const t = P.start + (1 - P.start - 0.06) * ((w + 0.35 * rnd()) / whorls)
    const rot = rnd() * Math.PI * 2
    for (let b = 0; b < per; b++) {
      if (rnd() < P.gap && lod === 0) continue
      const a = rot + (b / per) * Math.PI * 2 + (rnd() - 0.5) * 0.9
      let L = (P.crown * Math.pow(1 - t, 0.85) + 0.035) * (0.7 + 0.55 * rnd())
      if (P.asym > 0) {
        // wind-shaped: boughs swept to the lee side, short on the windward side
        const lee = 0.5 + 0.5 * Math.cos(a - windA)
        L *= 1 - P.asym + P.asym * 1.6 * lee
      }
      if (lod) L *= 1.15
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const y0 = t + 0.02 * rnd()
      const bx = bendX(t)
      const root = [bx + ca * 0.01, y0 + 0.02, sa * 0.01]
      const tip = [bx + ca * L, y0 - P.droop * L - 0.01, sa * L]
      const mid = 0.45
      const mx = bx + ca * L * mid
      const my = y0 - P.droop * L * mid * 0.6
      const mz = sa * L * mid
      const wdt = L * 0.42
      const th = L * 0.22
      const ring = [
        [mx - sa * wdt, my, mz + ca * wdt],
        [mx, my + th, mz],
        [mx + sa * wdt, my, mz - ca * wdt],
        [mx, my - th * 0.7, mz],
      ]
      const shade = 0.75 + 0.5 * rnd()
      const base = [P.col[0] * shade, P.col[1] * shade, P.col[2] * shade]
      const tipC = [base[0]! * 1.35 + 0.02, base[1]! * 1.4 + 0.025, base[2]! * 1.15]
      const br = rnd()
      const nrm = (p: number[]) => [p[0]! - bx, 0.45 * Math.hypot(p[0]! - bx, p[2]!) + 0.12, p[2]!]
      for (let k = 0; k < 4; k++) {
        const r0 = ring[k]!
        const r1 = ring[(k + 1) % 4]!
        for (const p of [root, r0, r1]) {
          const n = nrm(p)
          vert(p[0]!, p[1]!, p[2]!, n[0]!, n[1]!, n[2]!, base, 1, br)
        }
        for (const p of [r1, r0, tip]) {
          const n = nrm(p)
          vert(p[0]!, p[1]!, p[2]!, n[0]!, n[1]!, n[2]!, p === tip ? tipC : base, 1, br)
        }
      }
    }
  }
  // leader
  const lt = 1.0
  const lb = 0.9
  const lr = 0.03
  const lc = [P.col[0] * 1.2, P.col[1] * 1.25, P.col[2] * 1.1]
  for (let k = 0; k < 4; k++) {
    const a0 = (k / 4) * Math.PI * 2
    const a1 = ((k + 1) / 4) * Math.PI * 2
    const bx = bendX(1)
    vert(bx + Math.cos(a1) * lr, lb, Math.sin(a1) * lr, Math.cos(a1), 0.5, Math.sin(a1), lc, 1, 1)
    vert(bx + Math.cos(a0) * lr, lb, Math.sin(a0) * lr, Math.cos(a0), 0.5, Math.sin(a0), lc, 1, 1)
    vert(bx, lt, 0, 0, 1, 0, lc, 1, 1)
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.setAttribute('normal', new Float32BufferAttribute(nor, 3))
  g.setAttribute('color', new Float32BufferAttribute(col, 3))
  g.setAttribute('aAf', new Float32BufferAttribute(af, 2))
  return g
}

/** a fractured boulder of unit size: deformed icosphere, flattened by fracture planes */
function rockGeometry(vi: number): BufferGeometry {
  const g = new IcosahedronGeometry(1, 2)
  const p = g.attributes.position!
  let seed = 3301 + vi * 97
  const rnd = () => hashToUnit(hash2(seed++, 777))
  const sx = 0.85 + 0.5 * rnd()
  const sy = 0.5 + 0.35 * rnd()
  const sz = 0.75 + 0.45 * rnd()
  const planes: number[][] = []
  for (let i = 0; i < 4; i++) {
    const a = rnd() * Math.PI * 2
    const e = (rnd() - 0.3) * 1.2
    planes.push([Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e), 0.55 + 0.25 * rnd()])
  }
  const v = new Vector3()
  const cols: number[] = []
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i)
    const d = 1 + 0.16 * noise2(v.x * 1.7 + vi * 3.1, v.z * 1.7 + v.y * 1.3) + 0.06 * noise2(v.x * 4.1 - vi, v.y * 4.1 + v.z * 2.3)
    v.multiplyScalar(d)
    for (const pl of planes) {
      const k = v.x * pl[0]! + v.y * pl[1]! + v.z * pl[2]! - pl[3]!
      if (k > 0) v.set(v.x - pl[0]! * k * 0.92, v.y - pl[1]! * k * 0.92, v.z - pl[2]! * k * 0.92)
    }
    if (v.y < -0.3) v.y = -0.3 + (v.y + 0.3) * 0.25
    v.set(v.x * sx, v.y * sy, v.z * sz)
    p.setXYZ(i, v.x, v.y, v.z)
    const t = 0.24 + 0.08 * (v.y + 0.5) + 0.05 * noise2(v.x * 3.3 + vi, v.z * 3.3)
    cols.push(t * 0.98, t * 0.97, t * 1.0)
  }
  g.setAttribute('color', new Float32BufferAttribute(cols, 3))
  g.computeVertexNormals()
  return g
}

const TREE_MATERIAL = {
  vertexPars: /* glsl */ `
    attribute vec2 aAf;
    varying vec2 vAf;
    varying float vAfWb;
  `,
  vertexObject: /* glsl */ `
    {
      float afWb = 0.0;
      #ifdef USE_INSTANCING
        afWb = egWorldBlendAt((modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xz);
      #endif
      // Inverted World: most boughs wither back to the bare branch skeleton
      if (aAf.x > 0.5 && aAf.y < afWb * 0.7) transformed.xz *= 0.14;
      vAf = aAf;
      vAfWb = afWb;
    }
  `,
  fragmentPars: /* glsl */ `
    varying vec2 vAf;
    varying float vAfWb;
  `,
  fragmentColor: /* glsl */ `
    {
      // distant procedural crowns melt into the forest canopy tone (no faceted glints)
      float afD = distance(vEgWorldPos, cameraPosition);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.085, 0.055), smoothstep(250.0, 1100.0, afD) * 0.55);
    }
    if (vAfWb > 0.0) {
      float afL = dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11));
      vec3 afDead = vAf.x > 0.5 ? vec3(0.15, 0.12, 0.09) * (0.5 + 2.0 * afL) : vec3(0.02, 0.018, 0.018);
      diffuseColor.rgb = mix(diffuseColor.rgb, afDead, vAfWb);
      // rare restrained embers in the charred bark
      totalEmissiveRadiance += vec3(0.5, 0.06, 0.02) * 0.06 * vAfWb * (1.0 - vAf.x) * step(0.9, fract(vAf.y * 7.0 + vEgWorldPos.y * 0.37));
    }
  `,
}

const ROCK_MATERIAL = {
  vertexPars: /* glsl */ `
    varying vec3 vRkN;
  `,
  vertexNormal: /* glsl */ `
    #ifdef USE_INSTANCING
      vRkN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
    #else
      vRkN = normalize(mat3(modelMatrix) * objectNormal);
    #endif
  `,
  fragmentPars: /* glsl */ `
    varying vec3 vRkN;
    uniform sampler2D uRkTex;
  `,
  fragmentColor: /* glsl */ `
    {
      vec3 rkN = normalize(vRkN);
      vec3 rkP = vEgWorldPos;
      float rkNz = egNoise(rkP.xz * 0.9 + vec2(rkP.y * 0.3, 1.7));
      // moss on damp upper / north faces low down; snow caps high up
      float rkMoss = smoothstep(0.3, 0.85, rkN.y + 0.25 * rkNz + 0.25 * max(-rkN.z, 0.0)) * (1.0 - smoothstep(260.0, 460.0, rkP.y));
      float rkSnow = smoothstep(0.4, 0.8, rkN.y + 0.2 * rkNz) * smoothstep(420.0, 560.0, rkP.y);
      // Poly Haven granite, triplanar (no stretching on the faces), kept in the palette
      vec3 rkW = rkN * rkN;
      rkW *= rkW;
      rkW /= (rkW.x + rkW.y + rkW.z);
      vec3 rkT = texture(uRkTex, rkP.zy * 0.22).rgb * rkW.x + texture(uRkTex, rkP.xy * 0.22).rgb * rkW.z + texture(uRkTex, rkP.xz * 0.22).rgb * rkW.y;
      vec3 rkC = diffuseColor.rgb * (0.45 + 1.25 * dot(rkT, vec3(0.333))) * (0.9 + 0.2 * rkNz);
      // wet, darker and cooler stone in the spray of Veil Falls
      float rkWet = 1.0 - smoothstep(6.0, 26.0, distance(rkP.xz, vec2(${FALLS_MID[0].toFixed(1)}, ${FALLS_MID[1].toFixed(1)})));
      rkC *= mix(vec3(1.0), vec3(0.5, 0.56, 0.6), rkWet);
      rkC = mix(rkC, vec3(0.15, 0.22, 0.08), rkMoss * 0.7);
      rkC = mix(rkC, vec3(0.9, 0.9, 0.87), rkSnow);
      float rkWb = egWorldBlendAt(rkP.xz);
      if (rkWb > 0.0) {
        // obsidian stone, ash on the upper faces, selective crimson fractures
        vec3 rkI = mix(vec3(0.035, 0.03, 0.035), vec3(0.3, 0.29, 0.28), max(rkSnow, 0.45 * rkN.y * rkN.y));
        rkC = mix(rkC, rkI, rkWb);
        float rkF = 1.0 - abs(egNoise(rkP.xz * 0.45 + vec2(rkP.y * 0.6, 7.0)));
        totalEmissiveRadiance += vec3(0.45, 0.04, 0.03) * 0.3 * smoothstep(0.95, 0.99, rkF) * rkWb * (1.0 - rkSnow);
      }
      diffuseColor.rgb = rkC;
    }
  `,
}

const cellKey = (ix: number, iz: number) => (ix + 32768) * 65536 + (iz + 32768)

function buildEcosystem() {
  const root = new Group()
  root.name = 'alpine-ecosystem'
  const treeMat = createGardenMaterial({ name: 'alpine-tree', lighting: 'lambert', params: { vertexColors: true }, ...TREE_MATERIAL })
  const rockMat = createGardenMaterial({
    name: 'alpine-rock',
    lighting: 'lambert',
    params: { vertexColors: true },
    uniforms: { uRkTex: { value: envTexture('granite/rock_3_diff_1k.jpg') } },
    ...ROCK_MATERIAL,
  })
  const geos: BufferGeometry[] = []
  const mk = (geo: BufferGeometry, mat: typeof treeMat, max: number) => {
    geos.push(geo)
    const m = new InstancedMesh(geo, mat.material, max)
    m.count = 0
    m.frustumCulled = false
    m.castShadow = false
    m.receiveShadow = true
    m.setColorAt(0, new Color(1, 1, 1))
    root.add(m)
    return m
  }
  const near = PINES.map((_, i) => mk(pineGeometry(i, 0), treeMat, NEAR_MAX))
  // Phase 7A.4: textured CC0 trees (Quaternius) replace the procedural ones within IMP_R;
  // the procedural trees stay as the fallback and as the mid-distance level
  const IMP_R = 100
  const IMP_MAX = 400
  let imported: InstancedMesh[][] | null = null
  const impMats: { dispose: () => void }[] = []
  let disposed = false
  loadImportedTrees()
    .then((models) => {
      if (disposed) {
        for (const m of models) for (const p of m) p.geo.dispose()
        return
      }
      const cache = new Map<string, ReturnType<typeof importedTreeMaterial>>()
      imported = models.map((parts) =>
        parts.map((p) => {
          const key = (p.foliage ? 'f:' : 'b:') + (p.map ? p.map.uuid : '')
          let mat = cache.get(key)
          if (!mat) {
            mat = importedTreeMaterial(p.foliage, p.map)
            cache.set(key, mat)
            impMats.push(mat)
          }
          return mk(p.geo, mat, IMP_MAX)
        }),
      )
      lastX = Infinity
    })
    .catch(() => {
      // assets unavailable: keep the procedural trees
    })
  const far = mk(pineGeometry(0, 1), treeMat, FAR_MAX)
  const rocks = Array.from({ length: 6 }, (_, i) => mk(rockGeometry(i), rockMat, ROCK_MAX))

  const treeCache = new Map<number, TreeInstance[]>()
  const farCache = new Map<number, TreeInstance | null>()
  const rockCache = new Map<number, RockInstance[]>()
  const m4 = new Matrix4()
  const q = new Quaternion()
  const up = new Vector3(0, 1, 0)
  const pv = new Vector3()
  const sv = new Vector3()
  const c = new Color()
  let lastX = Infinity
  let lastZ = Infinity

  const setTree = (mesh: InstancedMesh, i: number, t: TreeInstance, wide: number) => {
    q.setFromAxisAngle(up, t.yaw)
    const w = t.h * (0.9 + 0.25 * t.c) * wide
    m4.compose(pv.set(t.x, t.y, t.z), q, sv.set(w, t.h, w))
    mesh.setMatrixAt(i, m4)
    c.setRGB(0.85 + 0.3 * t.c, 0.9 + 0.2 * ((t.c * 7.3) % 1), 0.85 + 0.3 * ((t.c * 3.7) % 1))
    mesh.setColorAt(i, c)
  }

  function update(cx: number, cz: number) {
    if (Math.hypot(cx - lastX, cz - lastZ) < 32) return
    lastX = cx
    lastZ = cz
    if (treeCache.size > CACHE_MAX) treeCache.clear()
    if (farCache.size > CACHE_MAX) farCache.clear()
    if (rockCache.size > CACHE_MAX) rockCache.clear()
    // near trees
    const counts = near.map(() => 0)
    const impCounts = [0, 0, 0, 0, 0, 0]
    const r = Math.ceil(NEAR_R / TREE_CELL)
    const ox = Math.floor(cx / TREE_CELL)
    const oz = Math.floor(cz / TREE_CELL)
    for (let j = -r; j <= r; j++) {
      for (let i = -r; i <= r; i++) {
        const ix = ox + i
        const iz = oz + j
        const dx = (ix + 0.5) * TREE_CELL - cx
        const dz = (iz + 0.5) * TREE_CELL - cz
        if (dx * dx + dz * dz > NEAR_R * NEAR_R) continue
        const key = cellKey(ix, iz)
        let list = treeCache.get(key)
        if (!list) {
          list = []
          treesInCell(ix, iz, list)
          treeCache.set(key, list)
        }
        for (const t of list) {
          const tdx = t.x - cx
          const tdz = t.z - cz
          const ip = imported ? imported[t.v] : undefined
          const rImp = t.h < 4 ? 60 : IMP_R
          if (ip && tdx * tdx + tdz * tdz < rImp * rImp && impCounts[t.v]! < IMP_MAX) {
            for (const m of ip) setTree(m, impCounts[t.v]!, t, 1)
            impCounts[t.v]!++
            continue
          }
          const n = counts[t.v]!
          if (n >= NEAR_MAX) continue
          setTree(near[t.v]!, n, t, 1)
          counts[t.v] = n + 1
        }
      }
    }
    imported?.forEach((parts, v) => {
      for (const m of parts) {
        m.count = impCounts[v] ?? 0
        m.instanceMatrix.needsUpdate = true
        if (m.instanceColor) m.instanceColor.needsUpdate = true
      }
    })
    near.forEach((m, i) => {
      m.count = counts[i]!
      m.instanceMatrix.needsUpdate = true
      if (m.instanceColor) m.instanceColor.needsUpdate = true
    })
    // far trees (one per forest cell), beyond the near band
    let nf = 0
    const rf = Math.ceil(FAR_R / FAR_CELL)
    const fx0 = Math.floor(cx / FAR_CELL)
    const fz0 = Math.floor(cz / FAR_CELL)
    for (let j = -rf; j <= rf && nf < FAR_MAX; j++) {
      for (let i = -rf; i <= rf && nf < FAR_MAX; i++) {
        const ix = fx0 + i
        const iz = fz0 + j
        const dx = (ix + 0.5) * FAR_CELL - cx
        const dz = (iz + 0.5) * FAR_CELL - cz
        const d2 = dx * dx + dz * dz
        if (d2 > FAR_R * FAR_R || d2 < FAR_IN * FAR_IN) continue
        const key = cellKey(ix, iz)
        let t = farCache.get(key)
        if (t === undefined) {
          t = farTreeInCell(ix, iz)
          farCache.set(key, t)
        }
        if (t) setTree(far, nf++, t, 1.25)
      }
    }
    far.count = nf
    far.instanceMatrix.needsUpdate = true
    if (far.instanceColor) far.instanceColor.needsUpdate = true
    // rocks
    const rc = rocks.map(() => 0)
    const rr = Math.ceil(ROCK_R / ROCK_CELL)
    const rx0 = Math.floor(cx / ROCK_CELL)
    const rz0 = Math.floor(cz / ROCK_CELL)
    for (let j = -rr; j <= rr; j++) {
      for (let i = -rr; i <= rr; i++) {
        const ix = rx0 + i
        const iz = rz0 + j
        const dx = (ix + 0.5) * ROCK_CELL - cx
        const dz = (iz + 0.5) * ROCK_CELL - cz
        if (dx * dx + dz * dz > ROCK_R * ROCK_R) continue
        const key = cellKey(ix, iz)
        let list = rockCache.get(key)
        if (!list) {
          list = []
          rocksInCell(ix, iz, list)
          rockCache.set(key, list)
        }
        for (const k of list) {
          const n = rc[k.v]!
          if (n >= ROCK_MAX) continue
          q.setFromAxisAngle(up, k.yaw)
          m4.compose(pv.set(k.x, k.y, k.z), q, sv.set(k.s, k.s * (k.sy ?? 1), k.s))
          rocks[k.v]!.setMatrixAt(n, m4)
          const g = 0.9 + 0.2 * ((k.yaw * 0.37) % 1)
          rocks[k.v]!.setColorAt(n, c.setRGB(g, g, g * (0.97 + 0.06 * k.c)))
          rc[k.v] = n + 1
        }
      }
    }
    rocks.forEach((m, i) => {
      m.count = rc[i]!
      m.instanceMatrix.needsUpdate = true
      if (m.instanceColor) m.instanceColor.needsUpdate = true
    })
  }

  return {
    root,
    update,
    dispose() {
      disposed = true
      for (const m of impMats) m.dispose()
      for (const g of geos) g.dispose()
      treeMat.dispose()
      rockMat.dispose()
      treeCache.clear()
      farCache.clear()
      rockCache.clear()
    },
  }
}

export default function AlpineEcosystem() {
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const eco = useMemo(() => buildEcosystem(), [])

  useEffect(() => {
    eco.update(camera.position.x, camera.position.z)
    compileForComposer(gl, eco.root, camera, scene)
    return () => eco.dispose()
  }, [eco, gl, camera, scene])

  useFrame(() => eco.update(camera.position.x, camera.position.z), FRAME_PRIORITY.effects)

  useSubsystemReady('mountain', true)
  return <primitive object={eco.root} />
}

import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { createGardenMaterial } from '../../shaders/materials/gardenMaterial'
import {
  PETAL_FRAGMENT_COLOR,
  PETAL_FRAGMENT_PARS,
  PETAL_VERTEX_NORMAL,
  PETAL_VERTEX_OBJECT,
  PETAL_VERTEX_PARS,
} from '../../shaders/particles/petalShader'
import { environmentState as env } from '../../systems/lighting/environment'
import { sharedUniforms } from '../../systems/lighting/sharedUniforms'
import { windState } from '../../systems/wind/windState'
import { worldState } from '../../systems/world/worldState'
import { srgb } from '../../utils/color'
import { mulberry32, smoothstep } from '../../utils/math'
import { compileForComposer } from '../../utils/warmup'
import { petalsDrawn, worldBlendSpan, type WorldSpan } from './invertedWorld'

/**
 * A few drifting petals (soft pink, white, the odd red one) tumbling on the breeze around
 * the viewer, mostly by day and in the golden hour. GPU-driven (see petalShader.ts); the
 * CPU only updates a few uniforms per frame. In the Inverted World they rise instead,
 * corrupted and torn, at any hour.
 */
const TILE = 14
const LAYER = 3.6
/** Inverted World: petals rise at this fraction of their garden fall speed */
const INVERTED_RISE = 0.55
/** Inverted World petal visibility (independent of the hour) */
const INVERTED_VISIBILITY = 0.7
const _span: WorldSpan = { lo: 0, hi: 0 }

/**
 * The playable character scatters nearby petals while it runs (uChScatter, written by
 * CharacterInteraction; 0 otherwise = unchanged): pushed out of its way and lifted,
 * spinning a little, back on their own path once it has passed.
 */
const PETAL_SCATTER = /* glsl */ `
if (uChScatter.w > 0.0) {
  vec3 egSc = egCharAvoid(transformed, uChScatter, 1.9, 1.1);
  vec3 egScD = egSc - transformed;
  float egScK = length(egScD);
  if (egScK > 1e-4) {
    float egScA = egScK * 6.0 + uTime * 9.0 + aPetalD.w * 40.0;
    egSc.y += sin(egScA) * egScK * 0.18;
    egSc.xz += vec2(cos(egScA * 0.7), sin(egScA * 0.9)) * egScK * 0.12;
  }
  transformed = egSc;
}
`

const COLORS = [
  { c: srgb('#f6c9d4'), w: 0.34 }, // soft pink
  { c: srgb('#fbf5ec'), w: 0.3 }, // white
  { c: srgb('#f3d9e3'), w: 0.2 }, // pale blush
  { c: srgb('#e8a7bb'), w: 0.09 }, // deeper pink
  { c: srgb('#c9363f'), w: 0.07 }, // poppy red
]

/** Small cupped petal, base at y = -0.5, tip at y = +0.5 (length 1, scaled per instance). */
function petalGeometry(): BufferGeometry {
  const rows = [
    { t: 0, w: 0.06 },
    { t: 0.2, w: 0.34 },
    { t: 0.45, w: 0.5 },
    { t: 0.7, w: 0.47 },
    { t: 0.88, w: 0.33 },
    { t: 1, w: 0.1 },
  ]
  const cols = [-1, -0.5, 0, 0.5, 1]
  const pos: number[] = []
  const uv: number[] = []
  const idx: number[] = []
  for (const r of rows) {
    for (const s of cols) {
      const x = s * r.w * 0.5
      const z = 0.13 * s * s * (0.4 + r.t) - 0.11 * r.t * r.t
      pos.push(x, r.t - 0.5, z)
      uv.push(s * 0.5 + 0.5, r.t)
    }
  }
  const nc = cols.length
  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < nc - 1; j++) {
      const a = i * nc + j
      idx.push(a, a + 1, a + nc, a + 1, a + nc + 1, a + nc)
    }
  }
  const g = new BufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(pos, 3))
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

function buildPetals(count: number) {
  const base = petalGeometry()
  const geometry = new InstancedBufferGeometry()
  geometry.index = base.index
  for (const name of ['position', 'normal', 'uv']) geometry.setAttribute(name, base.getAttribute(name))
  const rand = mulberry32(4242)
  const a = new Float32Array(count * 4)
  const b = new Float32Array(count * 4)
  const c = new Float32Array(count * 3)
  const d = new Float32Array(count * 4)
  const totalW = COLORS.reduce((s, k) => s + k.w, 0)
  for (let i = 0; i < count; i++) {
    a.set([rand(), rand(), rand(), 0.028 + rand() * 0.018], i * 4)
    // tumbling: random axis, 0.6–2.4 rad/s either way
    const rate = (0.6 + rand() * 1.8) * (rand() < 0.5 ? -1 : 1)
    b.set([Math.acos(1 - 2 * rand()), rand() * Math.PI * 2, rate, rand() * Math.PI * 2], i * 4)
    let pick = rand() * totalW
    let col = COLORS[0].c
    for (const k of COLORS) {
      pick -= k.w
      if (pick <= 0) {
        col = k.c
        break
      }
    }
    const tint = 0.94 + rand() * 0.1
    c.set([col.r * tint, col.g * tint, col.b * tint], i * 3)
    // fall 0.12–0.32 m/s, sway 0.9–2.1 rad/s, staggered visibility threshold
    d.set([0.12 + rand() * 0.2, 0.9 + rand() * 1.2, (0.9 * (i + rand())) / count, rand()], i * 4)
  }
  geometry.setAttribute('aPetalA', new InstancedBufferAttribute(a, 4))
  geometry.setAttribute('aPetalB', new InstancedBufferAttribute(b, 4))
  geometry.setAttribute('aPetalC', new InstancedBufferAttribute(c, 3))
  geometry.setAttribute('aPetalD', new InstancedBufferAttribute(d, 4))
  geometry.instanceCount = count

  const uniforms = {
    uPetalTile: { value: TILE },
    uPetalHeight: { value: LAYER },
    uPetalVisibility: { value: 0 },
    uPetalDrift: { value: 0.3 },
    uPetalInvVisibility: { value: 0 },
    uPetalFallOffset: { value: 0 },
  }
  const set = createGardenMaterial({
    name: 'petals',
    lighting: 'standard',
    terrain: true,
    translucency: 1.1,
    params: { side: DoubleSide, roughness: 0.62, metalness: 0 },
    uniforms,
    vertexPars: PETAL_VERTEX_PARS,
    vertexNormal: PETAL_VERTEX_NORMAL,
    vertexObject: PETAL_VERTEX_OBJECT + PETAL_SCATTER,
    fragmentPars: PETAL_FRAGMENT_PARS,
    fragmentColor: PETAL_FRAGMENT_COLOR,
  })
  const mesh = new Mesh(geometry, set.material)
  mesh.name = 'petals'
  mesh.frustumCulled = false
  mesh.receiveShadow = true
  mesh.castShadow = false
  return {
    mesh,
    uniforms,
    clock: { last: Number.NaN, offset: 0 },
    dispose: () => {
      base.dispose()
      geometry.dispose()
      set.dispose()
    },
  }
}

interface PetalsProps {
  count: number
  enabled: boolean
}

export function Petals({ count, enabled }: PetalsProps) {
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const petals = useMemo(() => buildPetals(count), [count])

  useEffect(() => {
    compileForComposer(gl, petals.mesh, camera, scene)
    return petals.dispose
  }, [petals, gl, camera, scene])

  useFrame(() => {
    // by day, most of all in the golden hour; a breezier day carries a few more
    const day = smoothstep(0.25, 0.65, env.dayFactor)
    const mood = 0.55 + 0.45 * env.golden + 0.25 * env.phases.morning
    const breeze = 0.8 + 0.5 * smoothstep(0.3, 0.6, windState.strength)
    const vis = enabled ? Math.min(1, day * mood * breeze) : 0
    petals.uniforms.uPetalVisibility.value = vis
    // Inverted World: withered petals rise at any hour (gravity reversed: the fall clock
    // runs backwards at INVERTED_RISE × the fall speed; untouched while the garden is settled)
    const invVis = enabled ? INVERTED_VISIBILITY : 0
    petals.uniforms.uPetalInvVisibility.value = invVis
    const time = sharedUniforms.uTime.value
    const clock = petals.clock
    const dt = Number.isNaN(clock.last) ? 0 : Math.min(0.1, Math.max(0, time - clock.last))
    clock.last = time
    if (worldState.blend > 0) clock.offset -= dt * worldState.blend * (1 + INVERTED_RISE)
    petals.uniforms.uPetalFallOffset.value = clock.offset
    const span = worldBlendSpan(worldState, _span)
    petals.mesh.visible = petalsDrawn(vis, invVis, span) > 0.002
  }, FRAME_PRIORITY.effects)

  return <primitive object={petals.mesh} />
}

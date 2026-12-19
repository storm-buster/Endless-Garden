import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  BufferGeometry,
  CustomBlending,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Points,
  ShaderMaterial,
  Vector2,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import {
  moteFragmentShader,
  moteVertexShader,
  wispFragmentShader,
  wispVertexShader,
} from '../../shaders/particles/invertedParticlesShader'
import { effectsUniforms } from '../../systems/effects/effectsUniforms'
import { sharedUniforms, withSharedUniforms } from '../../systems/lighting/sharedUniforms'
import { worldState } from '../../systems/world/worldState'
import { worldUniforms } from '../../systems/world/worldUniforms'
import { mulberry32 } from '../../utils/math'
import { compileForComposer } from '../../utils/warmup'
import { SKY_RENDER_ORDER } from '../atmosphere/skyMaterial'
import {
  invertedParticleCounts,
  invertedParticlesActive,
  invertedStillness,
  type InvertedParticleCounts,
} from './invertedWorld'

/**
 * The air of the Inverted World: floating ash, dark spores, rare embers, fine silver dust
 * (one point-sprite draw) and wisps of smoke between the flowers (one instanced draw).
 * GPU-animated and stateless (shaders/particles/invertedParticlesShader.ts); the CPU only
 * integrates the particle clock and the wind drift (both stop while the world holds
 * still) and sets a few uniforms. Not drawn at all while the garden is settled.
 *
 * Blending is premultiplied (ONE, ONE_MINUS_SRC_ALPHA) on non-`transparent` materials,
 * drawn after the sky dome: N8AO stays in its cheap opaque mode (see Fireflies.tsx) and
 * the particles still show against the sky.
 */

interface KindSpec {
  kind: number
  tile: number
  base: number
  height: number
  rise: [number, number]
  wander: [number, number]
  size: [number, number]
  /** share of the kind that already floats up during the fracture stage */
  early: number
}

const KINDS: Record<'ash' | 'spores' | 'embers' | 'dust', KindSpec> = {
  ash: { kind: 0, tile: 26, base: 0.15, height: 9, rise: [0.1, 0.3], wander: [0.25, 0.7], size: [0.03, 0.065], early: 0.75 },
  spores: { kind: 1, tile: 20, base: 0.2, height: 5.5, rise: [0.015, 0.06], wander: [0.15, 0.45], size: [0.016, 0.038], early: 0.4 },
  embers: { kind: 2, tile: 44, base: 0.25, height: 14, rise: [0.35, 0.8], wander: [0.4, 1.1], size: [0.012, 0.024], early: 0.25 },
  dust: { kind: 3, tile: 12, base: 0.08, height: 4.5, rise: [0.01, 0.05], wander: [0.1, 0.35], size: [0.004, 0.009], early: 0.85 },
}

const WISP_TILE = 64

const BLENDING = {
  blending: CustomBlending,
  blendSrc: OneFactor,
  blendDst: OneMinusSrcAlphaFactor,
  blendSrcAlpha: OneFactor,
  blendDstAlpha: OneMinusSrcAlphaFactor,
  transparent: false,
  depthWrite: false,
  depthTest: true,
} as const

function buildMotes(counts: InvertedParticleCounts) {
  const order = [
    [KINDS.ash, counts.ash],
    [KINDS.spores, counts.spores],
    [KINDS.embers, counts.embers],
    [KINDS.dust, counts.dust],
  ] as const
  const total = order.reduce((s, [, n]) => s + n, 0)
  const rand = mulberry32(6661)
  const pos = new Float32Array(total * 3)
  const a = new Float32Array(total * 4)
  const b = new Float32Array(total * 4)
  const c = new Float32Array(total * 4)
  let i = 0
  for (const [spec, n] of order) {
    for (let k = 0; k < n; k++, i++) {
      const lerp = (r: [number, number]) => r[0] + rand() * (r[1] - r[0])
      a.set([rand(), rand(), rand(), lerp(spec.size)], i * 4)
      b.set([lerp(spec.rise), lerp(spec.wander), rand() * 97 + 1, spec.kind], i * 4)
      // emergence key: the first `early` share appears while reality fractures (key < 0.43)
      const key = (k / Math.max(1, n)) < spec.early ? rand() * 0.42 : 0.6 + rand() * 0.4
      c.set([spec.tile, spec.base, spec.height, key], i * 4)
    }
  }
  const geometry = new BufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute(pos, 3))
  geometry.setAttribute('aMoteA', new Float32BufferAttribute(a, 4))
  geometry.setAttribute('aMoteB', new Float32BufferAttribute(b, 4))
  geometry.setAttribute('aMoteC', new Float32BufferAttribute(c, 4))
  return { geometry, count: total }
}

function buildWisps(count: number) {
  const geometry = new InstancedBufferGeometry()
  geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3))
  geometry.setIndex([0, 1, 2, 0, 2, 3])
  const rand = mulberry32(9137)
  const a = new Float32Array(count * 4)
  const b = new Float32Array(count * 4)
  for (let i = 0; i < count; i++) {
    a.set([rand(), rand(), rand() * 50 + 1, 3 + rand() * 4.5], i * 4)
    b.set([0.3 + rand() * 0.7, 0.45 + rand() * 0.35, 0.09 + rand() * 0.1, 2.2 + rand() * 1.2], i * 4)
  }
  geometry.setAttribute('aWispA', new InstancedBufferAttribute(a, 4))
  geometry.setAttribute('aWispB', new InstancedBufferAttribute(b, 4))
  geometry.instanceCount = count
  return geometry
}

function buildSystem(counts: InvertedParticleCounts) {
  const own = {
    uInvClock: { value: 0 },
    uInvDrift: { value: new Vector2() },
    uInvMotion: { value: 1 },
    uInvPixelScale: { value: 620 },
    uInvMaxPx: { value: 48 },
    uWispTile: { value: WISP_TILE },
  }
  const uniforms = withSharedUniforms(own)
  const motes = buildMotes(counts)
  const moteMaterial = new ShaderMaterial({
    name: 'inverted-motes',
    uniforms,
    vertexShader: moteVertexShader,
    fragmentShader: moteFragmentShader,
    ...BLENDING,
  })
  const points = new Points(motes.geometry, moteMaterial)
  points.name = 'inverted-motes'
  points.frustumCulled = false
  points.renderOrder = SKY_RENDER_ORDER + 20
  points.visible = false

  const wispGeometry = buildWisps(counts.wisps)
  const wispMaterial = new ShaderMaterial({
    name: 'inverted-wisps',
    uniforms,
    vertexShader: wispVertexShader,
    fragmentShader: wispFragmentShader,
    side: DoubleSide,
    ...BLENDING,
  })
  const wisps = new Mesh(wispGeometry, wispMaterial)
  wisps.name = 'inverted-wisps'
  wisps.frustumCulled = false
  wisps.renderOrder = SKY_RENDER_ORDER + 10
  wisps.visible = false

  return {
    own,
    points,
    wisps,
    last: { time: Number.NaN, wind: new Vector2() },
    dispose: () => {
      motes.geometry.dispose()
      moteMaterial.dispose()
      wispGeometry.dispose()
      wispMaterial.dispose()
    },
  }
}

const _size = new Vector2()
const _wind = new Vector2()

interface InvertedParticlesProps {
  /** the preset's firefly budget: the particle counts derive from it */
  fireflies: number
}

export function InvertedParticles({ fireflies }: InvertedParticlesProps) {
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const system = useMemo(() => buildSystem(invertedParticleCounts(fireflies)), [fireflies])
  const maxPointPx = useMemo(() => {
    const ctx = gl.getContext()
    const range = ctx.getParameter(ctx.ALIASED_POINT_SIZE_RANGE) as Float32Array | number[] | null
    return range && range.length > 1 ? Math.max(8, range[1]) : 64
  }, [gl])

  useEffect(() => {
    // compile up front, in the variant the composer draws with: the layers are hidden in
    // the garden and must not hitch at the toggle
    const { points, wisps } = system
    compileForComposer(gl, points, camera, scene)
    compileForComposer(gl, wisps, camera, scene)
    points.visible = false
    wisps.visible = false
    return system.dispose
  }, [system, gl, camera, scene])

  useFrame(() => {
    const u = system.own
    const last = system.last
    const time = sharedUniforms.uTime.value
    _wind.copy(effectsUniforms.uWindOffset.value)
    const dt = Number.isNaN(last.time) ? 0 : Math.min(0.1, Math.max(0, time - last.time))
    const still = invertedStillness(worldState, worldUniforms.uInvGaze.value.z)
    const motion = 1 - still
    const active = invertedParticlesActive(worldState)
    if (active) {
      u.uInvClock.value += dt * motion
      // the drift follows the wind's own advection, but stops while the world is still
      if (!Number.isNaN(last.time)) {
        const dx = _wind.x - last.wind.x
        const dz = _wind.y - last.wind.y
        if (dx * dx + dz * dz < 25) {
          u.uInvDrift.value.x += dx * motion
          u.uInvDrift.value.y += dz * motion
        }
      }
      u.uInvMotion.value = motion
      gl.getDrawingBufferSize(_size)
      u.uInvPixelScale.value = camera.projectionMatrix.elements[5] * 0.5 * _size.y
      u.uInvMaxPx.value = Math.min(maxPointPx, Math.max(24, _size.y * 0.05))
    }
    last.time = time
    last.wind.copy(_wind)
    system.points.visible = active
    system.wisps.visible = active
  }, FRAME_PRIORITY.effects)

  return (
    <>
      <primitive object={system.wisps} />
      <primitive object={system.points} />
    </>
  )
}

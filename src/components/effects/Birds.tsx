import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import {
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  Vector2,
} from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { birdFragmentShader, birdVertexShader } from '../../shaders/particles/birdShader'
import {
  BIRDS_PER_FLOCK,
  BirdFlocks,
  MAX_FLOCKS,
  birdWorldPresence,
  flockRate,
  type BirdWorldPresence,
  type FlockView,
} from '../../systems/effects/birdFlocks'
import { environmentState as env } from '../../systems/lighting/environment'
import { sharedUniforms, withSharedUniforms } from '../../systems/lighting/sharedUniforms'
import { terrainHeight } from '../../systems/terrain/heightField'
import { worldState } from '../../systems/world/worldState'
import { smoothstep } from '../../utils/math'
import { compileForComposer } from '../../utils/warmup'

/**
 * Occasional distant flocks by day (see systems/effects/birdFlocks.ts for the schedule
 * and shaders/particles/birdShader.ts for the animation). 42 instances of a 14-triangle
 * silhouette: negligible cost.
 */

/** Bird silhouette in flight-local space: x = right (span), y = up, z = forward. */
function birdGeometry(): InstancedBufferGeometry {
  // [x, y, z, side, spanFraction]
  const v: number[][] = [
    // body: head → tail
    [0, 0, 0.3, 0, 0],
    [0.045, 0, 0.05, 0, 0],
    [0, 0.02, -0.34, 0, 0],
    [-0.045, 0, 0.05, 0, 0],
    // right wing: root front/back, mid front/back, tip (broad, slightly swept)
    [0.04, 0, 0.14, 1, 0],
    [0.04, 0, -0.13, 1, 0],
    [0.27, 0.01, 0.08, 1, 0.5],
    [0.27, 0.01, -0.15, 1, 0.5],
    [0.5, 0.0, -0.12, 1, 1],
    // left wing
    [-0.04, 0, 0.14, -1, 0],
    [-0.04, 0, -0.13, -1, 0],
    [-0.27, 0.01, 0.08, -1, 0.5],
    [-0.27, 0.01, -0.15, -1, 0.5],
    [-0.5, 0.0, -0.12, -1, 1],
  ]
  const index = [
    0, 1, 2, 0, 2, 3,
    // right wing
    4, 6, 5, 5, 6, 7, 6, 8, 7,
    // left wing
    9, 10, 11, 10, 12, 11, 11, 12, 13,
  ]
  const g = new InstancedBufferGeometry()
  g.setAttribute('position', new Float32BufferAttribute(v.flatMap((p) => [p[0], p[1], p[2]]), 3))
  g.setAttribute('aWing', new Float32BufferAttribute(v.flatMap((p) => [p[3], p[4], 0]), 3))
  g.setIndex(index)
  const count = MAX_FLOCKS * BIRDS_PER_FLOCK
  const bird = new Float32Array(count * 4)
  for (let f = 0; f < MAX_FLOCKS; f++) {
    for (let k = 0; k < BIRDS_PER_FLOCK; k++) {
      const i = f * BIRDS_PER_FLOCK + k
      const seed = ((i * 0.6180339887) % 1) * 97 + 1
      bird.set([f, k, seed, ((i * 0.7548776662) % 1)], i * 4)
    }
  }
  g.setAttribute('aBird', new InstancedBufferAttribute(bird, 4))
  g.instanceCount = count
  return g
}

const _size = new Vector2()
const _view: FlockView = { x: 0, z: 0, yaw: 0 }
const _presence: BirdWorldPresence = { life: 1, visibility: 1, scatter: 0 }
/** seconds before the first flock returns once the garden is restored */
const RETURN_DELAY = 4

export function Birds() {
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)

  const system = useMemo(() => {
    const flocks = new BirdFlocks(terrainHeight)
    const geometry = birdGeometry()
    const uniforms = withSharedUniforms({
      uFlockA: { value: flocks.uniforms.a },
      uFlockB: { value: flocks.uniforms.b },
      uFlockC: { value: flocks.uniforms.c },
      uBirdVisibility: { value: 0 },
      uBirdScatter: { value: 0 },
      uBirdPixelScale: { value: 620 },
    })
    const material = new ShaderMaterial({
      name: 'birds',
      uniforms,
      vertexShader: birdVertexShader,
      fragmentShader: birdFragmentShader,
      side: DoubleSide,
    })
    const mesh = new Mesh(geometry, material)
    mesh.name = 'birds'
    mesh.frustumCulled = false
    return { flocks, geometry, material, mesh, gone: false }
  }, [])

  useEffect(() => {
    compileForComposer(gl, system.mesh, camera, scene)
    return () => {
      system.geometry.dispose()
      system.material.dispose()
    }
  }, [system, gl, camera, scene])

  useFrame(() => {
    const u = system.material.uniforms
    gl.getDrawingBufferSize(_size)
    u.uBirdPixelScale.value = camera.projectionMatrix.elements[5] * 0.5 * _size.y
    const day = smoothstep(0.35, 0.75, env.dayFactor)
    // Inverted World: the flocks flee in the hush, none fly there, they return after the settle
    const p = birdWorldPresence(worldState, _presence)
    u.uBirdVisibility.value = day * p.visibility
    u.uBirdScatter.value = p.scatter
    const time = sharedUniforms.uTime.value
    const cam = camera.position
    // camera yaw (0 looks toward −Z, positive toward −X)
    const e = camera.matrixWorld.elements
    const yaw = Math.atan2(e[8], e[10])
    _view.x = cam.x
    _view.z = cam.z
    _view.yaw = yaw
    const flocks = system.flocks
    if (p.life <= 0.001) {
      if (!system.gone) flocks.clear()
      system.gone = true
    } else if (system.gone && p.life >= 0.999) {
      // the garden is restored: the first flock comes back from afar a few seconds later
      system.gone = false
      flocks.resume(time, RETURN_DELAY)
    }
    flocks.update(time, flockRate(env.phases) * day * (system.gone ? 0 : smoothstep(0.9, 1, p.life)), _view)
    system.mesh.visible = day * p.visibility > 0.001 && flocks.active > 0
  }, FRAME_PRIORITY.effects)

  return <primitive object={system.mesh} />
}

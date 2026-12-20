import { useEffect, useMemo } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { Vector2 } from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { useGardenStore } from '../../stores/useGardenStore'
import { transformFx } from '../../systems/character/transform'
import { windState } from '../../systems/wind/windState'
import { compileForComposer } from '../../utils/warmup'
import { SKY_RENDER_ORDER } from '../atmosphere/skyMaterial'
import { CharacterFxPool } from './fx/characterFxPool'
import { emitCharacterFx } from './fx/characterFxEmitters'

/**
 * Character switch + transformation particles (transform workstream): golden motes,
 * luminous petals carried off by the wind, a soft silhouette of light, dark smoke and
 * crimson sparks, the gathering darkness, sparks along the spreading corruption front,
 * the dark energy aura, the awakening's ground wave and, on the return, dark shards
 * breaking off into light. One preallocated Points draw (premultiplied blending, after
 * the sky; fog-aware), compiled at mount, hidden while no particle is alive.
 */
const POOL_SIZE = { low: 1200, medium: 2048, high: 3072, ultra: 3584 } as const
const RATE_SCALE = { low: 0.4, medium: 0.7, high: 1, ultra: 1.15 } as const

const _size = new Vector2()

export function CharacterFX() {
  const quality = useGardenStore((s) => s.quality)
  const reduced = useGardenStore((s) => s.reducedEffects)
  const gl = useThree((s) => s.gl)
  const camera = useThree((s) => s.camera)
  const scene = useThree((s) => s.scene)
  const pool = useMemo(() => {
    const p = new CharacterFxPool(POOL_SIZE[quality] ?? 2048)
    p.points.renderOrder = SKY_RENDER_ORDER + 30
    return p
  }, [quality])
  const maxPointPx = useMemo(() => {
    const ctx = gl.getContext()
    const range = ctx.getParameter(ctx.ALIASED_POINT_SIZE_RANGE) as Float32Array | number[] | null
    return range && range.length > 1 ? Math.max(8, range[1]) : 64
  }, [gl])
  const clock = useMemo(() => ({ t: 0 }), [])

  useEffect(() => {
    // the program exists before the first switch / inversion (no hitch)
    compileForComposer(gl, pool.points, camera, scene)
    pool.points.visible = false
    return () => pool.dispose()
  }, [pool, gl, camera, scene])

  useFrame((_, delta) => {
    const dt = Math.min(Math.max(delta, 0), 0.1)
    clock.t += dt
    const u = pool.uniforms
    u.uFxTime.value = clock.t
    const gust = 1 + 0.8 * windState.gust
    u.uFxWind.value.set(windState.direction.x, windState.direction.y, 0.35 + 1.6 * windState.strength * gust)
    u.uFxSoft.value = reduced ? 0.6 : 1
    gl.getDrawingBufferSize(_size)
    const proj = (camera as { projectionMatrix: { elements: number[] } }).projectionMatrix
    u.uFxPixelScale.value = proj.elements[5] * 0.5 * _size.y
    u.uFxMaxPx.value = Math.min(maxPointPx, Math.max(24, _size.y * 0.08))

    emitCharacterFx({ pool, fx: transformFx, time: clock.t, dt, scale: (RATE_SCALE[quality] ?? 1) * (reduced ? 0.45 : 1) })
    pool.flush()
    pool.points.visible = clock.t < pool.aliveUntil
  }, FRAME_PRIORITY.characterFx)

  return <primitive object={pool.points} />
}

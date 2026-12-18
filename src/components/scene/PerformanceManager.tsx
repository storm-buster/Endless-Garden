import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useQuality } from '../../hooks/useQuality'
import { FRAME_PRIORITY } from '../../config/frame'
import { startup } from '../../config/startup'
import { perfState } from '../../systems/debug/perfState'
import { sharedUniforms } from '../../systems/lighting/sharedUniforms'
import { tickDebug } from '../../systems/debug/debugBridge'
import { clamp } from '../../utils/math'

/**
 * Adaptive resolution and render distance.
 *
 * Every second the average frame rate is evaluated. Under ~50 fps the device pixel
 * ratio steps down toward the preset minimum; once at the minimum, vegetation draw
 * distance shrinks (uDistanceScale, down to 0.6). With headroom both recover slowly.
 * Captures (?capture=1) use a fixed DPR of 1 for reproducible images.
 */
const WINDOW = 1.0

export function PerformanceManager() {
  const quality = useQuality()
  const setDpr = useThree((s) => s.setDpr)
  const gl = useThree((s) => s.gl)
  const acc = useRef({ time: 0, frames: 0, good: 0, warmup: 3, worst: 0 })

  useEffect(() => {
    const [min, max] = quality.dpr
    const device = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1
    const initial = startup.capture ? 1 : clamp(device, min, max)
    perfState.dpr = initial
    perfState.distanceScale = 1
    sharedUniforms.uDistanceScale.value = 1
    setDpr(initial)
  }, [quality, setDpr])

  // The composer renders several times per frame; accumulate renderer stats manually so
  // the debug bridge reports whole-frame draw calls and triangles.
  useEffect(() => {
    gl.info.autoReset = false
    return () => {
      gl.info.autoReset = true
    }
  }, [gl])

  useFrame((_, delta) => {
    const a = acc.current
    a.time += delta
    a.frames++
    a.worst = Math.max(a.worst, delta * 1000)
    if (a.time >= WINDOW) {
      const fps = a.frames / a.time
      perfState.fps = fps
      perfState.frameMs = (a.time / a.frames) * 1000
      perfState.worstFrameMs = a.worst
      a.worst = 0
      a.time = 0
      a.frames = 0
      if (a.warmup > 0) {
        a.warmup--
      } else if (!startup.capture) {
        const [min, max] = quality.dpr
        const device = window.devicePixelRatio || 1
        const ceiling = Math.min(max, Math.max(min, device))
        if (fps < 50) {
          a.good = 0
          if (perfState.dpr > min + 1e-3) {
            perfState.dpr = Math.max(min, perfState.dpr - (fps < 35 ? 0.2 : 0.1))
            setDpr(perfState.dpr)
          } else if (perfState.distanceScale > 0.6) {
            perfState.distanceScale = Math.max(0.6, perfState.distanceScale - 0.1)
          }
        } else if (fps > 58) {
          a.good++
          if (a.good >= 3) {
            a.good = 0
            if (perfState.distanceScale < 1) {
              perfState.distanceScale = Math.min(1, perfState.distanceScale + 0.1)
            } else if (perfState.dpr < ceiling - 1e-3) {
              perfState.dpr = Math.min(ceiling, perfState.dpr + 0.1)
              setDpr(perfState.dpr)
            }
          }
        }
        sharedUniforms.uDistanceScale.value = perfState.distanceScale
      }
    }

    // totals of the previous frame (all composer passes included)
    const info = gl.info
    tickDebug({
      fps: Math.round(perfState.fps * 10) / 10,
      frameMs: Math.round(perfState.frameMs * 100) / 100,
      worstFrameMs: Math.round(perfState.worstFrameMs * 10) / 10,
      dpr: perfState.dpr,
      distanceScale: perfState.distanceScale,
      calls: info.render.calls,
      triangles: info.render.triangles,
      points: info.render.points,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs?.length ?? 0,
      flowers: perfState.flowers.join('/'),
      quality: quality.level,
    })
    info.reset()
  }, FRAME_PRIORITY.first)

  return null
}

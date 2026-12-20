import { Canvas, type RootState } from '@react-three/fiber'
import { useCallback, useEffect, useState } from 'react'
import { NoToneMapping, SRGBColorSpace } from 'three'
import { WORLD } from '../../config/world'
import { startup } from '../../config/startup'
import { effectivePreset } from '../../hooks/useQuality'
import { useGardenStore } from '../../stores/useGardenStore'
import { Experience } from './Experience'

/**
 * The WebGL 2 canvas. Changing the graphics preset remounts the canvas (key), which
 * guarantees every subsystem rebuilds with its new budget and releases the old GPU
 * resources. Camera pose and time survive via mutable singletons.
 *
 * Three safety nets protect modest and dual-GPU laptops and the production build:
 *  - If the browser hands us a software (CPU) renderer — SwiftShader, llvmpipe, Microsoft
 *    Basic Render — we stop instead of pinning the processor at 100% (which can hang the
 *    machine) and tell the visitor how to turn hardware acceleration back on.
 *  - If the GPU context is lost (a driver reset / Windows TDR after an overload) we let the
 *    browser restore it and remount, instead of leaving a permanently black, glitching canvas.
 *  - We nudge React Three Fiber to re-measure the canvas after mount / layout settles, so a
 *    too-early measurement can't leave the scene rendering in a narrow strip (see below).
 */

/** Renderer-name fragments that mean "this is not really the GPU". */
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|basic render|software|microsoft basic/i

type Fault = null | 'software' | 'lost'

export function GardenCanvas() {
  const quality = useGardenStore((s) => s.quality)
  const preset = effectivePreset(quality)
  const viewMode = useGardenStore((s) => s.viewMode)
  const hasEntered = useGardenStore((s) => s.hasEntered)
  const [fault, setFault] = useState<Fault>(null)
  // Bumped after a lost context is restored, to force a fresh context + full subsystem rebuild.
  const [recoveryKey, setRecoveryKey] = useState(0)

  // In a production build the WebGL canvas can be measured before the external stylesheet
  // and layout settle, so React Three Fiber sizes it to a narrow left strip (the rest of the
  // screen stays black) until the next real window resize — most visible in third-person
  // view, the default. Dispatching a window 'resize' is what react-use-measure (R3F's sizing)
  // listens to, so we nudge a re-measure after mount, after fonts load, after the visitor
  // enters, and on any perspective change.
  useEffect(() => {
    if (startup.capture || typeof window === 'undefined') return
    let raf2 = 0
    let done = false
    const nudge = () => window.dispatchEvent(new Event('resize'))
    const raf1 = requestAnimationFrame(() => {
      nudge()
      raf2 = requestAnimationFrame(nudge)
    })
    const timer = window.setTimeout(nudge, 400)
    const fonts = document.fonts
    if (fonts?.ready) fonts.ready.then(() => !done && nudge()).catch(() => {})
    return () => {
      done = true
      cancelAnimationFrame(raf1)
      cancelAnimationFrame(raf2)
      window.clearTimeout(timer)
    }
  }, [viewMode, hasEntered])

  const onCreated = useCallback(({ gl }: RootState) => {
    gl.toneMapping = NoToneMapping
    gl.outputColorSpace = SRGBColorSpace
    gl.setClearColor(0x000000, 1)

    // Refuse to render this scene on a software rasteriser: it melts the CPU and can hang the
    // machine. We only stop when we can positively identify a software renderer.
    try {
      const ctx = gl.getContext()
      const dbg = ctx.getExtension('WEBGL_debug_renderer_info')
      const name = dbg ? String(ctx.getParameter(dbg.UNMASKED_RENDERER_WEBGL) ?? '') : ''
      if (SOFTWARE_RENDERER.test(name)) {
        setFault('software')
        return
      }
    } catch {
      // Renderer string blocked (privacy mode): carry on and render normally.
    }

    // Recover from a lost GPU context instead of leaving a permanent black screen.
    const canvas = gl.domElement
    canvas.addEventListener(
      'webglcontextlost',
      (e) => {
        e.preventDefault() // required, or the browser will not attempt to restore the context
        setFault('lost')
      },
      false,
    )
    canvas.addEventListener(
      'webglcontextrestored',
      () => {
        setFault(null)
        setRecoveryKey((k) => k + 1)
      },
      false,
    )
  }, [])

  if (fault === 'software') {
    return (
      <div className="eg-fallback">
        <h1>The Endless Garden</h1>
        <p>
          Your browser is drawing 3D on the CPU instead of the graphics card, which overloads the
          processor. Turn hardware acceleration back on — in Chrome or Edge: Settings → System → “Use
          graphics acceleration when available”, then reload the page. You can check the current
          state at chrome://gpu.
        </p>
      </div>
    )
  }

  return (
    <>
      <Canvas
        key={`${quality}:${recoveryKey}`}
        className="eg-canvas"
        flat
        dpr={1}
        shadows={preset.shadows ? 'percentage' : false}
        gl={{
          antialias: false,
          alpha: false,
          stencil: false,
          depth: true,
          powerPreference: 'high-performance',
          preserveDrawingBuffer: false,
        }}
        camera={{ fov: WORLD.cameraFov, near: WORLD.cameraNear, far: WORLD.cameraFar, position: [0, 2, 0] }}
        onCreated={onCreated}
      >
        <Experience />
      </Canvas>
      {fault === 'lost' && (
        <div className="eg-fallback" style={{ background: 'rgba(5, 7, 15, 0.72)' }}>
          <h1>Restoring the garden…</h1>
          <p>The graphics driver reset. Reconnecting to the GPU — if this message stays, reload the page.</p>
        </div>
      )}
    </>
  )
}

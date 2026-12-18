import { Canvas } from '@react-three/fiber'
import { NoToneMapping, SRGBColorSpace } from 'three'
import { WORLD } from '../../config/world'
import { effectivePreset } from '../../hooks/useQuality'
import { useGardenStore } from '../../stores/useGardenStore'
import { Experience } from './Experience'

/**
 * The WebGL 2 canvas. Changing the graphics preset remounts the canvas (key), which
 * guarantees every subsystem rebuilds with its new budget and releases the old GPU
 * resources. Camera pose and time survive via mutable singletons.
 */
export function GardenCanvas() {
  const quality = useGardenStore((s) => s.quality)
  const preset = effectivePreset(quality)
  return (
    <Canvas
      key={quality}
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
      onCreated={({ gl }) => {
        gl.toneMapping = NoToneMapping
        gl.outputColorSpace = SRGBColorSpace
        gl.setClearColor(0x000000, 1)
      }}
    >
      <Experience />
    </Canvas>
  )
}

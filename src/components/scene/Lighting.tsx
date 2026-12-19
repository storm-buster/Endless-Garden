import { useEffect, useMemo, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { HemisphereLight } from 'three'
import { SunLight } from 'three/addons/lights/SunLight.js'
import { FRAME_PRIORITY } from '../../config/frame'
import { useQuality } from '../../hooks/useQuality'
import { environmentState as env } from '../../systems/lighting/environment'
import { lerp, smoothstep } from '../../utils/math'

/**
 * Scene lights: one shadow-casting key light (SunLight = directional light with two
 * cascaded shadow maps; it is the sun by day and the moon by night) plus a hemisphere
 * light for sky/ground ambient. Both follow `environmentState` every frame.
 *
 * Shadow cascades re-render every `quality.shadowUpdateInterval` frames; the shadow
 * matrices update together with the maps, so a skipped frame only lags by one frame.
 */
export function Lighting() {
  const quality = useQuality()
  const gl = useThree((s) => s.gl)
  const key = useMemo(() => new SunLight(0xffffff, 1), [])
  const hemi = useMemo(() => new HemisphereLight(0xffffff, 0x444444, 1), [])
  const frame = useRef(0)

  useEffect(() => {
    key.name = 'garden-key-light'
    key.castShadow = quality.shadows
    const s = key.shadow
    s.mapSize.set(quality.shadowMapSize, quality.shadowMapSize)
    s.camera.far = Math.max(20, quality.shadowDistance)
    s.camera.near = 0.5
    s.bias = -0.00035
    s.normalBias = 0.035
    s.radius = 2.2
    hemi.name = 'garden-hemisphere'
    gl.shadowMap.autoUpdate = quality.shadowUpdateInterval <= 1
    return () => {
      gl.shadowMap.autoUpdate = true
      key.dispose()
      hemi.dispose()
    }
  }, [key, hemi, quality, gl])

  useFrame(() => {
    key.position.copy(env.keyLightDirection)
    key.color.copy(env.keyLightColor)
    key.intensity = env.keyLightIntensity
    // shadows soften as the sun sinks and are gentle under moonlight
    const low = 1 - smoothstep(0.05, 0.45, env.keyLightDirection.y)
    let radius = lerp(2.0, 4.5, low)
    let shadow = env.keyIsSun ? lerp(0.92, 0.78, low) : 0.62
    const b = env.worldBlend
    if (b > 0) {
      // Inverted World: long, soft, deep shadows under the blood moon, sharper where the
      // weak sun takes over (continuous in the sun's share: no pop when the body changes)
      const share = env.keySunShare
      radius = lerp(radius, lerp(3.2, 6.0, low), b)
      shadow = lerp(lerp(0.62, lerp(0.92, 0.78, low), share), lerp(0.74, lerp(0.86, 0.76, low), share), b)
    }
    key.shadow.radius = radius
    key.shadow.intensity = shadow

    hemi.color.copy(env.ambientSky)
    hemi.groundColor.copy(env.ambientGround)
    hemi.intensity = env.ambientIntensity

    if (quality.shadows && quality.shadowUpdateInterval > 1) {
      frame.current++
      if (frame.current % quality.shadowUpdateInterval === 0) gl.shadowMap.needsUpdate = true
    }
  }, FRAME_PRIORITY.lighting)

  return (
    <>
      <primitive object={key} />
      <primitive object={hemi} />
    </>
  )
}

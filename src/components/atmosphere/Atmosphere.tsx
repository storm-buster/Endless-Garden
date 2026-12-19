import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { SphereGeometry, type Mesh } from 'three'
import { FRAME_PRIORITY } from '../../config/frame'
import { useQuality } from '../../hooks/useQuality'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { setCloudMap } from '../../systems/lighting/atmosphereUniforms'
import { renderCloudMap } from './cloudMap'
import { renderMoonMap } from './moonTexture'
import { createSkyMaterial, moonMapSize, SKY_RENDER_ORDER } from './skyMaterial'

/**
 * The sky: one camera-centred dome shading, per pixel,
 *   - the shared analytic sky gradient (egSkyGradient — the fog uses the same model)
 *     with the twilight Earth's shadow / Belt of Venus,
 *   - a limb-darkened HDR sun and a phase-lit procedural moon,
 *   - cell-hashed stars turning with the celestial sphere (+ Milky Way on starDetail 1),
 *   - a drifting 2.5D cumulus layer (quality.cloudSteps ray-march steps) and cirrus.
 * The tileable noise behind clouds, cloud shadows and mist is generated once on the GPU
 * and bound globally (atmosphereUniforms.uCloudMap) so the meadow's cloud shadows match.
 */
export default function Atmosphere() {
  const quality = useQuality()
  const gl = useThree((s) => s.gl)
  const mesh = useRef<Mesh>(null)
  const frames = useRef(0)
  const [ready, setReady] = useState(false)

  const geometry = useMemo(() => new SphereGeometry(1000, 64, 32), [])
  const material = useMemo(() => createSkyMaterial(quality), [quality])

  useEffect(() => () => geometry.dispose(), [geometry])
  useEffect(() => () => material.dispose(), [material])

  useLayoutEffect(() => {
    const target = renderCloudMap(gl)
    setCloudMap(target.texture)
    return () => {
      setCloudMap(null)
      target.dispose()
    }
  }, [gl])

  // the blood-moon face (Inverted World), generated once on the GPU
  useLayoutEffect(() => {
    const size = moonMapSize(quality)
    const target = renderMoonMap(gl, size)
    const u = material.uniforms
    const previous = u.uMoonMap.value
    u.uMoonMap.value = target.texture
    u.uMoonMapSize.value = size
    return () => {
      u.uMoonMap.value = previous
      u.uMoonMapSize.value = 1
      target.dispose()
    }
  }, [gl, material, quality])

  useFrame(({ camera }) => {
    mesh.current?.position.copy(camera.position)
    // ready once the dome has been drawn (shader compiled) for a couple of frames
    if (frames.current < 3) {
      frames.current++
      if (frames.current === 3) setReady(true)
    }
  }, FRAME_PRIORITY.effects)

  useSubsystemReady('atmosphere', ready)
  return (
    <mesh ref={mesh} geometry={geometry} material={material} renderOrder={SKY_RENDER_ORDER} frustumCulled={false} />
  )
}

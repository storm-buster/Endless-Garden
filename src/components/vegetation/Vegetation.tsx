import { useEffect, useMemo, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { FRAME_PRIORITY } from '../../config/frame'
import { useQuality } from '../../hooks/useQuality'
import { useSubsystemReady } from '../../hooks/useSubsystemReady'
import { natureViewPos } from '../../systems/terrain/natureUniforms'
import { perfState } from '../../systems/debug/perfState'
import { disposeSpeciesGeometries } from './geometry'
import { FlowerStreamer } from './flowerStreamer'
import { Grass } from './Grass'
import { MeadowMap } from './meadowMap'

/** debug: `?vgdbg=nograss` / `noflowers` hide the grass / flowers (to inspect or profile) */
const VG_DBG = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('vgdbg') ?? '' : ''
const NO_GRASS = VG_DBG.includes('nograss')
const NO_FLOWERS = VG_DBG.includes('noflowers')

/**
 * The living meadow: nine streamed flower species (FlowerStreamer, worker-scattered
 * chunks, three LODs), GPU clipmap grass and the camera-centred meadow map that lets
 * the grass carry the meadow's blooms into the mid-distance.
 */
export default function Vegetation() {
  const quality = useQuality()
  const camera = useThree((s) => s.camera)
  const gl = useThree((s) => s.gl)
  const [ready, setReady] = useState(false)
  const streamer = useMemo(() => new FlowerStreamer(quality), [quality])
  const meadowMap = useMemo(() => new MeadowMap(), [])

  useEffect(
    () => () => {
      streamer.dispose()
      disposeSpeciesGeometries()
    },
    [streamer],
  )
  useEffect(() => () => meadowMap.dispose(), [meadowMap])

  useFrame((_, delta) => {
    natureViewPos.copy(camera.position)
    meadowMap.update(gl, camera.position.x, camera.position.z)
    streamer.update(camera, Math.min(delta, 0.1), perfState.distanceScale)
    perfState.flowers = streamer.stats()
    if (!ready && streamer.ready) setReady(true)
  }, FRAME_PRIORITY.streaming)

  useSubsystemReady('vegetation', ready)

  return (
    <>
      {!NO_FLOWERS && <primitive object={streamer.group} />}
      {!NO_GRASS && <Grass quality={quality} />}
    </>
  )
}

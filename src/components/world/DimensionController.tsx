import { useRef } from 'react'
import { useFrame } from '@react-three/fiber'
import { FRAME_PRIORITY } from '../../config/frame'
import { startup } from '../../config/startup'
import { gardenStore } from '../../stores/useGardenStore'
import { cameraState } from '../../systems/camera/cameraState'
import { settleWorld, stepWorld, worldState } from '../../systems/world/worldState'
import { applyWorldToUniforms } from '../../systems/world/worldUniforms'

/**
 * Advances the garden ↔ Inverted World transition every frame (before the environment
 * is computed) and publishes it to the world uniforms. The transition runs on real
 * time (it ignores the time-of-day pause) and never touches the camera, the terrain or
 * the vegetation buffers: both worlds are the same geometry, re-shaded.
 */

// The starting world comes from the store (URL ?world=…); settle once at load.
settleWorld(gardenStore.getState().world, worldState)
worldState.target = worldState.from
if (startup.worldT !== undefined) worldState.pinned = startup.worldT
applyWorldToUniforms(worldState)

export function DimensionController() {
  const waited = useRef(0)
  useFrame((_, delta) => {
    // wait for the camera rig's first pose: a transition (or a pinned QA timeline) anchors
    // its wave at the player, which must not be the camera's placeholder origin
    // (without a rig, e.g. ?only=atmosphere, give up waiting after ~1 s)
    if (!cameraState.initialized && waited.current++ < 60) return
    const s = gardenStore.getState()
    worldState.reducedEffects = s.reducedEffects
    const cam = cameraState.position
    stepWorld(worldState, s.world, delta, cam.x, cam.z)
    applyWorldToUniforms(worldState)
  }, FRAME_PRIORITY.world)
  return null
}

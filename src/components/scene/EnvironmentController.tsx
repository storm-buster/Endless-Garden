import { useFrame } from '@react-three/fiber'
import { FRAME_PRIORITY } from '../../config/frame'
import { gardenStore } from '../../stores/useGardenStore'
import { timeState } from '../../systems/time/timeState'
import { computeEnvironment, environmentState } from '../../systems/lighting/environment'
import { applyEnvironmentToUniforms, sharedUniforms } from '../../systems/lighting/sharedUniforms'
import { updateAtmosphereUniforms } from '../../systems/lighting/atmosphereUniforms'
import { updateWind } from '../../systems/wind/windSystem'
import { terrainHeight } from '../../systems/terrain/heightField'
import { wrapHour } from '../../utils/math'
import { updateBloodMoon } from '../../systems/world/bloodMoon'
import { worldState } from '../../systems/world/worldState'

/**
 * Advances the time of day, derives the full environment from it and pushes it to the
 * shared uniforms. Also drives the wind. Runs before everything that renders.
 *
 * The zustand store receives a throttled copy of the time (≈10 Hz) for the UI; when the
 * user scrubs the slider, the store value differs from the last pushed one and wins.
 */
const STORE_PUSH_INTERVAL = 0.1

let lastPushed = Number.NaN
let pushTimer = 0

export function EnvironmentController() {
  useFrame((state, delta) => {
    const dt = Math.min(delta, 0.1)
    const store = gardenStore.getState()

    // external change (slider, URL, debug bridge) → adopt it
    if (store.timeOfDay !== lastPushed) {
      timeState.hour = store.timeOfDay
      lastPushed = store.timeOfDay
    }

    if (store.isPlaying && store.daySpeed > 0) {
      timeState.deltaHours = dt * store.daySpeed
      timeState.hour = wrapHour(timeState.hour + timeState.deltaHours)
      pushTimer += dt
      if (pushTimer >= STORE_PUSH_INTERVAL) {
        pushTimer = 0
        lastPushed = timeState.hour
        store.setTimeOfDay(timeState.hour)
      }
    } else {
      timeState.deltaHours = 0
    }

    computeEnvironment(timeState.hour, environmentState)
    applyEnvironmentToUniforms(environmentState)
    updateAtmosphereUniforms(environmentState, dt)
    updateBloodMoon(timeState.hour, worldState)
    sharedUniforms.uTime.value = state.clock.elapsedTime

    const cam = state.camera.position
    sharedUniforms.uMistBaseHeight.value = terrainHeight(cam.x, cam.z) - 0.6
  }, FRAME_PRIORITY.environment)

  useFrame((_, delta) => {
    updateWind(delta)
  }, FRAME_PRIORITY.wind)

  return null
}

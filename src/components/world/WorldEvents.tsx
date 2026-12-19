import { useEffect } from 'react'
import { useFrame } from '@react-three/fiber'
import { FRAME_PRIORITY } from '../../config/frame'
import { cameraState } from '../../systems/camera/cameraState'
import { sharedUniforms } from '../../systems/lighting/sharedUniforms'
import { windState } from '../../systems/wind/windState'
import { worldState } from '../../systems/world/worldState'
import { worldUniforms } from '../../systems/world/worldUniforms'
import { applyEventOutputs } from '../../systems/world/events/apply'
import { EventScheduler, eventsActive, type EventSchedulerState } from '../../systems/world/events/scheduler'
import { createEventContext, EVENT_NAMES, isEventName, type EventName } from '../../systems/world/events/types'

/**
 * The EnvironmentalEventManager's frame hook: rare, unpredictable disturbances of the
 * settled Inverted World (see src/systems/world/events/). It only drives uniforms and
 * audio cues; the responses live in the consuming systems.
 *
 * Runs right after the DimensionController (camera pose and world state are final, the
 * wind / environment / effects of this frame already see the new values).
 *
 * Debug
 *   ?invevent=<name>        force that event ~3 s after the Inverted World has settled
 *                           (and the scene is ready); works with ?world=inverted
 *   ?inveventdelay=<s>      change that delay
 *   window.__gardenEvents   { names, trigger(name), state() }
 */
export const EVENTS_PRIORITY = FRAME_PRIORITY.events

interface GardenEventsDebug {
  readonly names: readonly EventName[]
  /** start `name` now (queued until the Inverted World has settled) */
  trigger: (name: string) => boolean
  state: () => EventSchedulerState
}

declare global {
  interface Window {
    __gardenEvents?: GardenEventsDebug
  }
}

// One scheduler per page: it survives canvas remounts (quality changes).
const scheduler = new EventScheduler({ seed: (Math.random() * 0xffffffff) >>> 0 })
const ctx = createEventContext()

const params = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search)
const forcedRaw = params?.get('invevent') ?? null
const forcedName: EventName | null = isEventName(forcedRaw) ? forcedRaw : null
const forcedDelay = (() => {
  const v = Number(params?.get('inveventdelay') ?? '')
  return Number.isFinite(v) && v >= 0 && params?.get('inveventdelay') ? v : 3
})()
if (forcedRaw && !forcedName) console.warn(`[world-events] unknown ?invevent=${forcedRaw}; known: ${EVENT_NAMES.join(', ')}`)
let forcedQueued = forcedName === null
let appliedIdle = false

if (typeof window !== 'undefined') {
  window.__gardenEvents = Object.freeze({
    names: EVENT_NAMES,
    trigger: (name: string) => (isEventName(name) ? scheduler.trigger(name) : false),
    state: () => scheduler.state(),
  })
}

function readContext(): void {
  const w = worldState
  ctx.active = eventsActive(w)
  const p = cameraState.position
  ctx.camX = p.x
  ctx.camZ = p.z
  ctx.yaw = cameraState.yaw
  ctx.pitch = cameraState.pitch
  ctx.speed = cameraState.speed
  ctx.windX = windState.direction.x
  ctx.windZ = windState.direction.y
  const m = worldUniforms.uBloodMoonDir.value
  ctx.moonX = m.x
  ctx.moonY = m.y
  ctx.moonZ = m.z
  ctx.moonVis = worldUniforms.uBloodMoon.value.x
  ctx.fireflyActivity = sharedUniforms.uFireflyActivity.value
  ctx.reducedEffects = w.reducedEffects
}

export function WorldEvents() {
  useEffect(() => {
    // a remount must republish the current values
    appliedIdle = false
  }, [])
  useFrame((_, delta) => {
    readContext()
    if (!forcedQueued && forcedName !== null && window.__garden?.ready) {
      scheduler.force(forcedName, forcedDelay)
      forcedQueued = true
    }
    scheduler.step(ctx, delta)
    // nothing running and the defaults already published: nothing to write
    if (scheduler.idle && appliedIdle) return
    applyEventOutputs(scheduler.out, worldState.cues)
    appliedIdle = scheduler.idle
  }, EVENTS_PRIORITY)
  return null
}

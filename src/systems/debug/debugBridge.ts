import { gardenStore } from '../../stores/useGardenStore'
import { timeState } from '../time/timeState'
import { cameraState } from '../camera/cameraState'
import { DEG2RAD } from '../../utils/math'
import { worldState, type WorldId } from '../world/worldState'
import { environmentState } from '../lighting/environment'
import { isQualityLevel } from '../../config/quality'

/**
 * Readiness + diagnostics bridge used by automated captures (scripts/capture.mjs,
 * scripts/soak.mjs) and for debugging from the console via `window.__garden`.
 *
 * Every scene subsystem registers an expectation when its wrapper mounts and must
 * call `reportReady(name)` (through `useSubsystemReady`) once its initial content is
 * visible (e.g. the chunks around the camera are generated).
 */
const systems: Record<string, boolean> = {}
let frame = 0
let allReadySince = -1
const SETTLE_FRAMES = 30

interface GardenWorldDebug {
  /** same as pressing I */
  toggle: () => void
  set: (world: WorldId) => void
  /** pin the transition timeline at t seconds (frozen; toward the other world), null = release */
  pin: (t: number | null) => void
  state: () => {
    from: WorldId
    target: WorldId
    t: number
    direction: number
    transitioning: boolean
    blend: number
    hush: number
    fracture: number
    settle: number
    radius: number
  }
}

interface GardenDebugBridgeFull extends GardenDebugBridge {
  teleport: (x: number, z: number, yawDeg?: number, pitchDeg?: number) => void
  camera: () => { x: number; y: number; z: number; yaw: number; pitch: number }
  world: GardenWorldDebug
  /** read-only snapshot of the live environment (QA) */
  env: () => {
    hour: number
    keyIntensity: number
    ambientIntensity: number
    exposure: number
    saturation: number
    fog: number
    zenith: [number, number, number]
    horizon: [number, number, number]
  }
  setQuality: (q: string) => void
}

const bridge: GardenDebugBridgeFull = {
  ready: false,
  frame: 0,
  systems,
  info: {},
  setTime: (hour: number) => {
    timeState.hour = ((hour % 24) + 24) % 24
    gardenStore.getState().setTimeOfDay(timeState.hour)
  },
  setPlaying: (playing: boolean) => gardenStore.getState().setPlaying(playing),
  getState: () => {
    const { timeOfDay, isPlaying, quality, cameraMode, uiVisible, world } = gardenStore.getState()
    return { timeOfDay, isPlaying, quality, cameraMode, uiVisible, world, hour: timeState.hour, blend: worldState.blend }
  },
  teleport: (x, z, yawDeg, pitchDeg) => {
    cameraState.teleportRequest = {
      x,
      z,
      yaw: yawDeg === undefined ? undefined : yawDeg * DEG2RAD,
      pitch: pitchDeg === undefined ? undefined : pitchDeg * DEG2RAD,
    }
  },
  camera: () => ({
    x: cameraState.position.x,
    y: cameraState.position.y,
    z: cameraState.position.z,
    yaw: cameraState.yaw,
    pitch: cameraState.pitch,
  }),
  env: () => ({
    hour: environmentState.hour,
    keyIntensity: environmentState.keyLightIntensity,
    ambientIntensity: environmentState.ambientIntensity,
    exposure: environmentState.exposure,
    saturation: environmentState.saturation,
    fog: environmentState.fogDensity,
    zenith: [environmentState.skyZenith.r, environmentState.skyZenith.g, environmentState.skyZenith.b],
    horizon: [environmentState.skyHorizon.r, environmentState.skyHorizon.g, environmentState.skyHorizon.b],
  }),
  setQuality: (q) => {
    if (isQualityLevel(q)) gardenStore.getState().setQuality(q)
  },
  world: {
    toggle: () => gardenStore.getState().toggleWorld(),
    set: (world) => gardenStore.getState().setWorld(world),
    pin: (t) => {
      worldState.pinned = t === null ? null : Math.max(0, t)
    },
    state: () => ({
      from: worldState.from,
      target: worldState.target,
      t: worldState.t,
      direction: worldState.direction,
      transitioning: worldState.transitioning,
      blend: worldState.blend,
      hush: worldState.hush,
      fracture: worldState.fracture,
      settle: worldState.settle,
      radius: worldState.wave.radius,
    }),
  },
}

if (typeof window !== 'undefined') window.__garden = bridge

export function expectSubsystem(name: string): void {
  if (!(name in systems)) systems[name] = false
  allReadySince = -1
}

export function forgetSubsystem(name: string): void {
  delete systems[name]
}

export function reportReady(name: string, ready = true): void {
  if (systems[name] === ready) return
  systems[name] = ready
  if (!ready) allReadySince = -1
}

export function tickDebug(info: Record<string, unknown>): void {
  frame++
  bridge.frame = frame
  bridge.info = info
  const all = Object.values(systems).every(Boolean)
  if (all && allReadySince < 0) allReadySince = frame
  if (!all) allReadySince = -1
  bridge.ready = all && allReadySince >= 0 && frame - allReadySince >= SETTLE_FRAMES
}

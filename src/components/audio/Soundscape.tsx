import { useEffect } from 'react'
import { gardenStore, useGardenStore } from '../../stores/useGardenStore'
import { WORLD } from '../../config/world'
import { environmentState } from '../../systems/lighting/environment'
import { windState } from '../../systems/wind/windState'
import { windWave } from '../../systems/wind/windField'
import { cameraState } from '../../systems/camera/cameraState'
import { getAudioContext, onAudioContextCreated, unlockAudio } from '../../systems/audio/context'
import { SoundscapeEngine, type AudioStatus, type EngineFrame } from '../../systems/audio/engine'

/**
 * Ambient soundscape (DOM side, no visuals). Starts only once the visitor entered with
 * a gesture and sound is enabled; mutes with the sound button (fade, then the audio
 * context is suspended), follows the volume setting, and goes quiet in hidden tabs.
 */
const UPDATE_MS = 50

let engine: SoundscapeEngine | null = null

const frame: EngineFrame = {
  phases: environmentState.phases,
  windStrength: 0,
  windGust: 0,
  windWave: 0,
  windDirX: 1,
  windDirZ: 0,
  camX: 0,
  camZ: 0,
  camYaw: 0,
  speed: 0,
  altitude: 1.5,
  onFoot: 0,
}

function readFrame(): EngineFrame {
  const p = cameraState.position
  frame.phases = environmentState.phases
  frame.windStrength = windState.strength
  frame.windGust = windState.gust
  frame.windWave = windWave(p.x, p.z)
  frame.windDirX = windState.direction.x
  frame.windDirZ = windState.direction.y
  frame.camX = p.x
  frame.camZ = p.z
  frame.camYaw = cameraState.yaw
  frame.speed = cameraState.speed
  frame.altitude = Math.max(0, p.y - cameraState.groundHeight)
  const explore = gardenStore.getState().cameraMode === 'explore'
  frame.onFoot = explore && Math.abs(frame.altitude - WORLD.eyeHeight) < 0.3 ? 1 : 0
  return frame
}

function ensureEngine(): SoundscapeEngine | null {
  if (engine) return engine
  const ctx = getAudioContext()
  if (!ctx) return null
  try {
    engine = new SoundscapeEngine(ctx)
  } catch {
    return null // a broken Web Audio implementation must never take the page down
  }
  engine.setVolume(gardenStore.getState().volume)
  return engine
}

/** Minimal read-only audio status for QA scripts and the console (window.__gardenAudio). */
interface GardenAudioDebug {
  status: () => AudioStatus | { state: AudioContextState | 'none'; active: false; master: 0; layers: Record<string, number> }
  debug: () => ReturnType<SoundscapeEngine['debug']> | null
}
if (typeof window !== 'undefined') {
  const bridge: GardenAudioDebug = {
    status: () => engine?.status() ?? { state: getAudioContext()?.state ?? 'none', active: false, master: 0, layers: {} },
    debug: () => engine?.debug() ?? null,
  }
  ;(window as Window & { __gardenAudio?: GardenAudioDebug }).__gardenAudio = Object.freeze(bridge)
}

export default function Soundscape() {
  const entered = useGardenStore((s) => s.hasEntered)
  const enabled = useGardenStore((s) => s.audioEnabled)
  const volume = useGardenStore((s) => s.volume)
  const wanted = entered && enabled

  // start / stop with fades; tab visibility; late context creation by a gesture
  useEffect(() => {
    if (!wanted) {
      engine?.setActive(false)
      return
    }
    const apply = () => {
      const e = ensureEngine()
      if (e) e.setActive(!document.hidden)
    }
    apply()
    const offCreated = onAudioContextCreated(apply)
    const onVisibility = () => apply()
    // some browsers keep the context suspended until a gesture: resume on the next one
    const onGesture = () => {
      const ctx = getAudioContext()
      if (!ctx) unlockAudio()
      else if (ctx.state !== 'running' && !document.hidden) ctx.resume().catch(() => {})
      apply()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pointerdown', onGesture)
    window.addEventListener('keydown', onGesture)
    return () => {
      offCreated()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pointerdown', onGesture)
      window.removeEventListener('keydown', onGesture)
    }
  }, [wanted])

  useEffect(() => {
    engine?.setVolume(volume)
  }, [volume])

  // world → audio parameters at ~20 Hz (independent of the render loop)
  useEffect(() => {
    if (!wanted) return
    const id = window.setInterval(() => {
      if (engine && engine.isActive && !document.hidden) engine.update(readFrame())
    }, UPDATE_MS)
    return () => window.clearInterval(id)
  }, [wanted])

  // full teardown only when the whole app unmounts
  useEffect(
    () => () => {
      engine?.dispose()
      engine = null
    },
    [],
  )

  return null
}

import { useEffect } from 'react'
import { gardenStore, useGardenStore } from '../../stores/useGardenStore'
import { WORLD } from '../../config/world'
import { environmentState } from '../../systems/lighting/environment'
import { windState } from '../../systems/wind/windState'
import { windWave } from '../../systems/wind/windField'
import { cameraState } from '../../systems/camera/cameraState'
import { getAudioContext, onAudioContextCreated, unlockAudio } from '../../systems/audio/context'
import { SoundscapeEngine, type AudioStatus, type EngineFrame } from '../../systems/audio/engine'
import type { AudioTap } from '../../systems/audio/garden/tap'
import { characterAudio } from '../../systems/audio/character'
import { worldState } from '../../systems/world/worldState'
import { timeState } from '../../systems/time/timeState'

/**
 * Ambient soundscape (DOM side, no visuals). Starts only once the visitor entered with
 * a gesture and sound is enabled; mutes with the sound button (fade, then the audio
 * context is suspended), follows the volume setting, and goes quiet in hidden tabs.
 */
const UPDATE_MS = 50

let engine: SoundscapeEngine | null = null

const frame: EngineFrame = {
  phases: environmentState.phases,
  hour: timeState.hour,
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
  blend: 0,
  hush: 0,
  fracture: 0,
  settle: 0,
  direction: 0,
  transitioning: false,
  cues: worldState.cues,
  reducedEffects: false,
}

function readFrame(): EngineFrame {
  const p = cameraState.position
  frame.phases = environmentState.phases
  frame.hour = timeState.hour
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
  // world transition (advanced every frame by the DimensionController)
  frame.blend = worldState.blend
  frame.hush = worldState.hush
  frame.fracture = worldState.fracture
  frame.settle = worldState.settle
  // absolute heading for the score: +1 toward the Inverted World, -1 toward the garden
  // (worldState.direction is relative to the world the transition started from)
  frame.direction = worldState.transitioning ? (worldState.inner - worldState.outer) * (worldState.direction || 1) : 0
  frame.transitioning = worldState.transitioning
  frame.cues = worldState.cues
  frame.reducedEffects = worldState.reducedEffects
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
  characterAudio.attach(engine) // character sounds ride the master stage (never the music buses)
  ensureTap(engine)
  return engine
}

// ---- debug-only recorder (?audiotap=1, scripts/audio-check.mjs): never loaded otherwise
const TAP_WANTED = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('audiotap') === '1'
let tap: AudioTap | null = null
let tapPending = false

function ensureTap(e: SoundscapeEngine): void {
  if (!TAP_WANTED || tap || tapPending) return
  tapPending = true
  // the music bus may be built in a later stage: wait for it (max 5 s)
  const waitMusic = (tries: number): Promise<void> =>
    e.tapNodes().music || tries <= 0 ? Promise.resolve() : new Promise((r) => window.setTimeout(r, 250)).then(() => waitMusic(tries - 1))
  waitMusic(20)
    .then(() => import('../../systems/audio/garden/tap'))
    .then(({ createAudioTap }) =>
      createAudioTap(e.ctx, e.tapNodes(), () => {
        const s = e.status()
        const m = e.metrics()
        return {
          ...m,
          master: s.master,
          pad: s.layers.pad,
          natureGain: s.world?.natureGain ?? 1,
          musicGain: s.world?.musicGain ?? 1,
          musicHz: s.world?.musicFilterHz ?? 0,
          hour: timeState.hour,
          blend: worldState.blend,
          hush: worldState.hush,
          settle: worldState.settle,
        }
      }),
    )
    .then((t) => {
      tap = t
    })
    .catch((err) => {
      console.warn('[audio] tap failed', err)
      tapPending = false
    })
}

/** Minimal read-only audio status for QA scripts and the console (window.__gardenAudio). */
interface GardenAudioDebug {
  status: () => AudioStatus | { state: AudioContextState | 'none'; active: false; master: 0; layers: Record<string, number> }
  debug: () => ReturnType<SoundscapeEngine['debug']> | null
  /** debug recorder, only with ?audiotap=1 */
  tap: () => AudioTap | null
}
if (typeof window !== 'undefined') {
  const bridge: GardenAudioDebug = {
    status: () => engine?.status() ?? { state: getAudioContext()?.state ?? 'none', active: false, master: 0, layers: {} },
    debug: () => engine?.debug() ?? null,
    tap: () => tap,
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
    // some browsers keep the context suspended until a gesture: resume on the next one.
    // Cheap and idempotent: key auto-repeat while walking must not touch the audio graph.
    const onGesture = (e: Event) => {
      if ((e as KeyboardEvent).repeat) return
      const ctx = getAudioContext()
      if (!ctx) unlockAudio()
      else if (ctx.state !== 'running' && !document.hidden) ctx.resume().catch(() => {})
      if (!engine || !engine.isActive) apply()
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
    let lastKick = 0
    const id = window.setInterval(() => {
      if (!engine || !engine.isActive || document.hidden) return
      // watchdog: active but the context is not running (a resume() that has not completed,
      // or a browser/OS interruption): ask again, at most once a second
      const state = engine.ctx.state as string
      if (state === 'suspended' || state === 'interrupted') {
        const now = performance.now()
        if (now - lastKick > 1000) {
          lastKick = now
          engine.ctx.resume().catch(() => {})
        }
        return
      }
      engine.update(readFrame())
    }, UPDATE_MS)
    return () => window.clearInterval(id)
  }, [wanted])

  // full teardown only when the whole app unmounts
  useEffect(
    () => () => {
      characterAudio.detach()
      engine?.dispose()
      engine = null
    },
    [],
  )

  return null
}

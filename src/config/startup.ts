import { isQualityLevel, type QualityLevel } from './quality'
import type { WorldId } from '../systems/world/worldState'

/**
 * Startup options parsed once from the URL query string. They are used for
 * deep links, automated visual QA (scripts/capture.mjs) and debugging.
 *
 *   ?time=18.75          start at a given hour (0..24)
 *   &freeze=1            do not advance time automatically
 *   &quality=high        force a preset (low|medium|high|ultra)
 *   &mode=cinematic      start in cinematic camera mode
 *   &cam=x,z,yaw,pitch[,height]   initial camera pose (degrees; height above ground)
 *   &ui=0                hide the interface
 *   &only=sky,terrain    mount only the listed scene subsystems (debug isolation)
 *   &capture=1           skip the intro overlay, disable UI fading, expose readiness
 *   &debug=1             show stats
 *   &audio=0             keep audio off
 *   &fxoff=ao,shafts     debug: disable effects (ao, shafts, bloom, dof, shadows, msaa)
 *   &world=inverted      start (settled) in the Inverted World
 *   &worldt=4.2          debug: pin the transition toward the other world at 4.2 s (frozen)
 */
export interface CameraPose {
  x: number
  z: number
  yawDeg: number
  pitchDeg: number
  /** Height of the eye above the terrain (defaults to WORLD.eyeHeight). */
  height?: number
}

export interface StartupOptions {
  time?: number
  freeze: boolean
  quality?: QualityLevel
  mode?: 'explore' | 'cinematic'
  cam?: CameraPose
  ui?: boolean
  only?: string[]
  capture: boolean
  debug: boolean
  audio?: boolean
  /** debug: disable individual effects, e.g. ?fxoff=ao,shafts,bloom,dof,shadows,msaa */
  fxOff: string[]
  /** starting dimension (settled) */
  world?: WorldId
  /** debug: transition timeline pinned at this time (s) */
  worldT?: number
}

function num(value: string | null): number | undefined {
  if (value === null || value.trim() === '') return undefined
  const n = Number(value)
  return Number.isFinite(n) ? n : undefined
}

function flag(value: string | null): boolean | undefined {
  if (value === null) return undefined
  return !(value === '0' || value === 'false' || value === 'off')
}

export function parseStartup(search: string): StartupOptions {
  const p = new URLSearchParams(search)
  const time = num(p.get('time'))
  const quality = p.get('quality')
  const mode = p.get('mode')
  let cam: CameraPose | undefined
  const camRaw = p.get('cam')
  if (camRaw) {
    const parts = camRaw.split(',').map((v) => Number(v))
    if (parts.length >= 4 && parts.slice(0, 4).every(Number.isFinite)) {
      cam = { x: parts[0], z: parts[1], yawDeg: parts[2], pitchDeg: parts[3] }
      if (parts.length >= 5 && Number.isFinite(parts[4])) cam.height = parts[4]
    }
  }
  const only = p.get('only')
  const fxOff = p.get('fxoff')
  const world = p.get('world')
  const worldT = num(p.get('worldt'))
  return {
    time: time === undefined ? undefined : ((time % 24) + 24) % 24,
    freeze: flag(p.get('freeze')) ?? false,
    quality: isQualityLevel(quality) ? quality : undefined,
    mode: mode === 'cinematic' || mode === 'explore' ? mode : undefined,
    cam,
    ui: flag(p.get('ui')),
    only: only ? only.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
    capture: flag(p.get('capture')) ?? false,
    debug: flag(p.get('debug')) ?? false,
    audio: flag(p.get('audio')),
    fxOff: fxOff ? fxOff.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean) : [],
    world: world === 'inverted' || world === 'garden' ? world : undefined,
    worldT: worldT === undefined ? undefined : Math.max(0, worldT),
  }
}

export const startup: StartupOptions =
  typeof window === 'undefined' ? parseStartup('') : parseStartup(window.location.search)

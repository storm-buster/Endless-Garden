import { noise2 } from '../terrain/noise'
import { sharedUniforms } from '../lighting/sharedUniforms'
import { effectsUniforms } from '../effects/effectsUniforms'
import { cameraState } from '../camera/cameraState'
import { worldState } from '../world/worldState'
import { worldUniforms } from '../world/worldUniforms'
import { windState } from './windState'
import { windAlong, windFrontAt, windGustAt, windStillAt } from './windField'
import { mulberry32 } from '../../utils/math'

/**
 * Drives the global breeze:
 *  - a slowly meandering direction (±25° over minutes) and a gently breathing strength;
 *  - the wave pattern is advected along the current direction (`offset`), so it always
 *    travels with the wind and never spins when the wind veers;
 *  - gusts are *local*: soft curved bands spawned upwind of the viewer that drift across
 *    the meadow a little faster than the breeze (sharp leading edge, long soft tail).
 *    Most are gentle; roughly one in four is a little stronger.
 *
 * Inverted World (worldState):
 *  - stage 1 hush: strength and gusts fade to near zero (the meadow holds its breath) and
 *    come back with the new world's character as the hush releases;
 *  - inverted character (global blend): colder, heavier, less predictable air — irregular
 *    lulls, sudden direction shifts, fewer but heavier and faster gust bands (the slow
 *    heavy sway itself lives in wind.glsl). The extras draw from their own random stream,
 *    so the garden's gust sequence is exactly the one it always had.
 *
 * Debug (URL, see parseWindDebug): ?invfront=amp[,distance,speed,period], ?invstill=r, ?invgaze=k.
 */
const rand = mulberry32(90210)
/** separate stream for the Inverted World extras (never disturbs the garden sequence) */
const invRand = mulberry32(13013)

/** Base heading (radians) the wind meanders around; roughly from the west toward the east. */
const BASE_HEADING = Math.atan2(0.340136, 0.940376)

/** Tunables of the Inverted World wind (exported for tests). */
export const INVERTED_WIND = {
  /** fraction of strength and gusts left at full hush */
  hushFloor: 0.04,
  /** gust spawn intervals are this many times longer in the Inverted World */
  gustIntervalScale: 2.4,
  /** pattern advection slows down (heavier air) */
  speedScale: 0.75,
  /** sudden veers: offset range (rad) and swing duration (s) */
  veerMin: 0.3,
  veerMax: 0.85,
  veerSwing: 1.8,
} as const

interface BandLife {
  alive: boolean
  age: number
  peak: number
  /** extra drift (m/s) on top of the pattern advection: gust fronts outrun the breeze */
  extraSpeed: number
  /** 1 → 0 while retiring */
  fade: number
  retiring: boolean
}

const bands: BandLife[] = windState.gusts.map(() => ({
  alive: false,
  age: 0,
  peak: 0,
  extraSpeed: 0,
  fade: 1,
  retiring: false,
}))

let clock = 0
let nextGustAt = 9
let primed = false

// sudden direction shifts (Inverted World)
let veer = 0
let veerFrom = 0
let veerTo = 0
let veerAge = 1e3
let nextVeerAt = 11

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

function pickPeak(): number {
  // mostly gentle, occasionally a little stronger
  return rand() < 0.74 ? 0.3 + rand() * 0.32 : 0.66 + rand() * 0.34
}

function spawnBand(cameraAlong: number, distanceUpwind: number, inv: number): boolean {
  let i = -1
  for (let k = 0; k < bands.length; k++) {
    if (!bands[k].alive) {
      i = k
      break
    }
  }
  if (i < 0) return false
  const life = bands[i]
  life.alive = true
  life.age = 0
  life.peak = pickPeak()
  life.extraSpeed = 0.6 + rand() * 1.4
  life.fade = 1
  life.retiring = false
  let width = 12 + rand() * 16
  // Inverted World: fewer, heavier, broader and faster gusts
  const invPeak = 0.82 + invRand() * 0.18
  const invSpeed = 1.8 + invRand() * 2.4
  const invWidth = 22 + invRand() * 22
  if (inv > 0) {
    life.peak += (invPeak - life.peak) * inv
    life.extraSpeed += (invSpeed - life.extraSpeed) * inv
    width += (invWidth - width) * inv
  }
  windState.gusts[i].set(cameraAlong - distanceUpwind, width, 0, rand() * 100)
  return true
}

function updateBands(step: number, cameraAlong: number, calm: number): void {
  for (let i = 0; i < bands.length; i++) {
    const life = bands[i]
    const g = windState.gusts[i]
    if (!life.alive) {
      g.z = 0
      continue
    }
    life.age += step
    g.x += life.extraSpeed * step
    const rel = g.x - cameraAlong // > 0: downwind of the viewer
    if (!life.retiring && (rel > 240 || Math.abs(rel) > 900 || life.age > 150)) life.retiring = true
    if (life.retiring) {
      life.fade -= step / 4
      if (life.fade <= 0) {
        life.alive = false
        g.z = 0
        continue
      }
    }
    const fadeIn = Math.min(1, life.age / 4)
    const ease = fadeIn * fadeIn * (3 - 2 * fadeIn)
    g.z = life.peak * ease * Math.max(0, life.fade) * calm
  }
}

/** Inverted World: a heading offset that jumps to a new value every 10–32 s (swinging over ~2 s). */
function updateVeer(step: number): void {
  if (clock >= nextVeerAt) {
    veerFrom = veer
    const mag = INVERTED_WIND.veerMin + invRand() * (INVERTED_WIND.veerMax - INVERTED_WIND.veerMin)
    // swing to the other side most of the time (a real shift, not a wobble)
    const side = veer > 0 ? (invRand() < 0.8 ? -1 : 1) : invRand() < 0.8 ? 1 : -1
    veerTo = side * mag
    veerAge = 0
    nextVeerAt = clock + 10 + invRand() * 22
  }
  veerAge += step
  veer = veerFrom + (veerTo - veerFrom) * smoothstep(0, INVERTED_WIND.veerSwing, veerAge)
}

/** Inverted World base strength: colder and heavier, broken by irregular lulls (≈0.04 .. 0.62). */
export function invertedStrength(t: number): number {
  const lullN = noise2(t * 0.035, 12.7) * 0.7 + noise2(t * 0.13, 5.5) * 0.3
  const lull = smoothstep(-0.42, 0.12, lullN)
  return (0.5 + 0.12 * noise2(t * 0.008, 2.9)) * (0.08 + 0.92 * lull)
}

// ---------------------------------------------------------------- debug events
/**
 * Debug / QA stand-ins for the event manager (only when the URL asks for them):
 *   ?invfront=1             gust front: spawns 300 m upwind of the viewer, 14 m/s, every 30 s
 *   ?invfront=-1            the same as a windless ghost wave
 *   ?invfront=a,d,v,p       amplitude a (-1..1.5), d m upwind, v m/s (0 = frozen there), period p s
 *   ?invstill=r             motionless patch (radius 30·r m) 25 m ahead of the starting view
 *   ?invgaze=k              global stillness k (uInvGaze.z)
 */
export interface WindDebug {
  front: { amp: number; dist: number; speed: number; period: number } | null
  still: number
  gaze: number
}

export function parseWindDebug(search: string): WindDebug {
  const p = new URLSearchParams(search)
  const out: WindDebug = { front: null, still: 0, gaze: 0 }
  const f = p.get('invfront')
  if (f) {
    const v = f.split(',').map((s) => Number(s))
    const ok = (i: number, d: number) => (v.length > i && Number.isFinite(v[i]) ? v[i] : d)
    const amp = ok(0, 1)
    if (amp !== 0) {
      out.front = {
        amp: Math.max(-1, Math.min(1.5, amp)),
        dist: ok(1, 300),
        speed: Math.max(0, ok(2, 14)),
        period: Math.max(5, ok(3, 30)),
      }
    }
  }
  const s = Number(p.get('invstill'))
  if (Number.isFinite(s) && s > 0) out.still = s
  const g = Number(p.get('invgaze'))
  if (Number.isFinite(g) && g > 0) out.gaze = Math.min(1, g)
  return out
}

const debug: WindDebug =
  typeof window === 'undefined' ? { front: null, still: 0, gaze: 0 } : parseWindDebug(window.location.search)

/** radius (m) of the debug front at spawn: a gently curved front line */
const DEBUG_FRONT_R0 = 450
let debugAge = 1e9
let debugStillSet = false

function updateDebugEvents(step: number): void {
  const cam = cameraState.position
  if (debug.front) {
    const f = debug.front
    const fr = worldUniforms.uInvFront.value
    debugAge += step
    if (debugAge >= f.period) {
      debugAge = 0
      const d = DEBUG_FRONT_R0 + f.dist
      fr.set(cam.x - windState.direction.x * d, cam.z - windState.direction.y * d, DEBUG_FRONT_R0, 0)
    }
    fr.z = DEBUG_FRONT_R0 + f.speed * debugAge
    const env = smoothstep(0, 1.5, debugAge) * (1 - smoothstep(f.period - 3, f.period, debugAge))
    fr.w = f.amp * (f.speed > 0 ? env : 1)
  }
  if (debug.still > 0 && !debugStillSet && cameraState.initialized) {
    debugStillSet = true
    const fx = -Math.sin(cameraState.yaw)
    const fz = -Math.cos(cameraState.yaw)
    worldUniforms.uInvStill.value.set(cam.x + fx * 25, cam.z + fz * 25, 30 * debug.still, 1)
  }
  if (debug.gaze > 0) worldUniforms.uInvGaze.value.z = debug.gaze
}

// ---------------------------------------------------------------- update
export function updateWind(dt: number): void {
  const step = Math.min(Math.max(dt, 0), 0.1)
  clock += step
  const inv = Math.min(1, Math.max(0, worldState.blend))
  // stage 1: the meadow holds its breath
  const calm = 1 - (1 - INVERTED_WIND.hushFloor) * Math.min(1, Math.max(0, worldState.hush))

  // direction meanders ±25° over minutes (+ sudden shifts in the Inverted World)
  updateVeer(step)
  const heading =
    BASE_HEADING + noise2(clock * 0.004, 3.3) * 0.45 + noise2(clock * 0.017, 9.1) * 0.08 + veer * inv
  windState.direction.set(Math.cos(heading), Math.sin(heading))

  // base strength breathes slowly between ~0.28 and ~0.6 (never still)
  let strength = 0.44 + noise2(clock * 0.011, 1.7) * 0.16 + noise2(clock * 0.05, 4.2) * 0.04
  if (inv > 0) strength += (invertedStrength(clock) - strength) * inv
  windState.strength = strength * calm

  // the pattern travels with the wind
  windState.speed = 2.6 + windState.strength * 4
  if (inv > 0) windState.speed *= 1 + (INVERTED_WIND.speedScale - 1) * inv
  windState.scroll += windState.speed * step
  windState.offset.x += windState.direction.x * windState.speed * step
  windState.offset.y += windState.direction.y * windState.speed * step

  // gust bands, spawned upwind of the viewer so they are seen crossing the meadow
  const cam = cameraState.position
  const cameraAlong = windAlong(cam.x - windState.offset.x, cam.z - windState.offset.y)
  if (!primed) {
    primed = true
    spawnBand(cameraAlong, 45, inv)
    spawnBand(cameraAlong, 190, inv)
  }
  if (clock >= nextGustAt && spawnBand(cameraAlong, 130 + rand() * 170, inv)) {
    const r = rand()
    // (the garden keeps its exact original arithmetic)
    nextGustAt = inv > 0 ? clock + (8 + r * 14) * (1 + (INVERTED_WIND.gustIntervalScale - 1) * inv) : clock + 8 + r * 14
  }
  updateBands(step, cameraAlong, calm)
  windState.gust = windGustAt(cam.x, cam.z)

  if (debug.front || debug.still > 0 || debug.gaze > 0) updateDebugEvents(step)
  windState.front = windFrontAt(cam.x, cam.z, 0)
  windState.still = windStillAt(cam.x, cam.z)

  const u = sharedUniforms
  u.uWindDirection.value.copy(windState.direction)
  u.uWindStrength.value = windState.strength
  u.uWindGust.value = windState.gust
  u.uWindScroll.value = windState.scroll
  const e = effectsUniforms
  e.uWindOffset.value.copy(windState.offset)
  for (let i = 0; i < windState.gusts.length; i++) e.uWindGusts.value[i].copy(windState.gusts[i])
}

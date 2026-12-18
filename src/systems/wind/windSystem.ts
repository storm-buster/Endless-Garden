import { noise2 } from '../terrain/noise'
import { sharedUniforms } from '../lighting/sharedUniforms'
import { effectsUniforms } from '../effects/effectsUniforms'
import { cameraState } from '../camera/cameraState'
import { windState } from './windState'
import { windAlong, windGustAt } from './windField'
import { mulberry32 } from '../../utils/math'

/**
 * Drives the global breeze:
 *  - a slowly meandering direction (±25° over minutes) and a gently breathing strength;
 *  - the wave pattern is advected along the current direction (`offset`), so it always
 *    travels with the wind and never spins when the wind veers;
 *  - gusts are *local*: soft curved bands spawned upwind of the viewer that drift across
 *    the meadow a little faster than the breeze (sharp leading edge, long soft tail).
 *    Most are gentle; roughly one in four is a little stronger.
 */
const rand = mulberry32(90210)

/** Base heading (radians) the wind meanders around; roughly from the west toward the east. */
const BASE_HEADING = Math.atan2(0.340136, 0.940376)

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

function pickPeak(): number {
  // mostly gentle, occasionally a little stronger
  return rand() < 0.74 ? 0.3 + rand() * 0.32 : 0.66 + rand() * 0.34
}

function spawnBand(cameraAlong: number, distanceUpwind: number): boolean {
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
  windState.gusts[i].set(cameraAlong - distanceUpwind, 12 + rand() * 16, 0, rand() * 100)
  return true
}

function updateBands(step: number, cameraAlong: number): void {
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
    g.z = life.peak * ease * Math.max(0, life.fade)
  }
}

export function updateWind(dt: number): void {
  const step = Math.min(Math.max(dt, 0), 0.1)
  clock += step

  // direction meanders ±25° over minutes
  const heading = BASE_HEADING + noise2(clock * 0.004, 3.3) * 0.45 + noise2(clock * 0.017, 9.1) * 0.08
  windState.direction.set(Math.cos(heading), Math.sin(heading))

  // base strength breathes slowly between ~0.28 and ~0.6 (never still)
  windState.strength = 0.44 + noise2(clock * 0.011, 1.7) * 0.16 + noise2(clock * 0.05, 4.2) * 0.04

  // the pattern travels with the wind
  windState.speed = 2.6 + windState.strength * 4
  windState.scroll += windState.speed * step
  windState.offset.x += windState.direction.x * windState.speed * step
  windState.offset.y += windState.direction.y * windState.speed * step

  // gust bands, spawned upwind of the viewer so they are seen crossing the meadow
  const cam = cameraState.position
  const cameraAlong = windAlong(cam.x - windState.offset.x, cam.z - windState.offset.y)
  if (!primed) {
    primed = true
    spawnBand(cameraAlong, 45)
    spawnBand(cameraAlong, 190)
  }
  if (clock >= nextGustAt && spawnBand(cameraAlong, 130 + rand() * 170)) {
    nextGustAt = clock + 8 + rand() * 14
  }
  updateBands(step, cameraAlong)
  windState.gust = windGustAt(cam.x, cam.z)

  const u = sharedUniforms
  u.uWindDirection.value.copy(windState.direction)
  u.uWindStrength.value = windState.strength
  u.uWindGust.value = windState.gust
  u.uWindScroll.value = windState.scroll
  const e = effectsUniforms
  e.uWindOffset.value.copy(windState.offset)
  for (let i = 0; i < windState.gusts.length; i++) e.uWindGusts.value[i].copy(windState.gusts[i])
}

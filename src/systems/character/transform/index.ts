import { Color, Vector3 } from 'three'
import { startup } from '../../../config/startup'
import { gardenStore } from '../../../stores/useGardenStore'
import { environmentState } from '../../lighting/environment'
import { sharedUniforms } from '../../lighting/sharedUniforms'
import { worldState } from '../../world/worldState'
import { characterEvents, characterState, type Gender } from '../characterState'
import { characterUniforms, type CharacterInstanceUniforms } from '../characterUniforms'
import {
  AWAKEN_AT,
  CORRUPT_DURATION,
  createCorruptionValues,
  evaluateCorruption,
  stageLevelIn,
  stageLevelOut,
  worldCorruptionTime,
} from './corruption'
import {
  controlGender,
  createSwitchState,
  otherGender,
  stepSwitch,
  switchFade,
  switchProgress,
  type SwitchEventType,
  type SwitchState,
} from './switchTimeline'

/**
 * Character transformation driver (transform workstream). Called by the assembler
 * (Character.tsx) once per frame before the characters are posed. Single writer of
 * characterUniforms (except uChTime), the instance uniforms (uChFade / uChFadeMode) and
 * the selection + transformation block of characterState.
 *
 *  1. Character switch (gardenStore.character): switchTimeline.ts - a reversible ~2 s
 *     overlapping dissolve, control swaps at the midpoint, switchStart / switchSwap /
 *     switchEnd events. uChFadeMode = worldState.blend. startup.charFade pins the
 *     selected character's dissolve (the other stays hidden).
 *  2. Dimensional transformation: corruption.ts - every uniform is a function of the
 *     world timeline (both directions, reversals included); startup.charForm pins it.
 *     corruptStage (strength = stage, tag in/out) and awaken events. Rim light from the
 *     environment: crimson blood-moon light in the Inverted World, a soft cool moon / sky
 *     rim in the garden at night, very subtle by day.
 *
 * `transformFx` publishes what the particles (components/character/CharacterFX.tsx) need.
 */
export const transformFx = {
  /** current uChFade per character */
  fade: { male: 1, female: 0 } as Record<Gender, number>,
  /** d(uChFade)/dt per character (negative = dissolving) */
  fadeRate: { male: 0, female: 0 } as Record<Gender, number>,
  /** 0 garden .. 1 Inverted World (switch FX style) */
  mode: 0,
  switching: false,
  /** startup.charFade pins the dissolve (FX treat it as a steady dissolve) */
  pinnedFade: false,
  /** the character currently dissolving away / materialising ('' = none) */
  leaving: '' as Gender | '',
  arriving: '' as Gender | '',
  /** seconds since the last switchStart */
  switchAge: 1e3,
  corruption: createCorruptionValues(),
  /** +1 corrupting, -1 returning to the garden, 0 settled */
  trend: 0 as -1 | 0 | 1,
}

export type TransformFxState = typeof transformFx

let sw: SwitchState | null = null
let initialized = false
let prevTc = 0
let prevIn = 0
let prevOut = 0
let nowTime = 0

const _dir = new Vector3()
const _garden = new Color()
const _inv = new Color()
const CRIMSON_FLOOR = new Color(0.16, 0.012, 0.01)
const COOL_TINT = new Color(0.78, 0.88, 1.12)

function emitSwitch(type: SwitchEventType, tag: Gender): void {
  const p = characterState.position
  characterEvents.emit(type, nowTime, p.x, p.y + 1, p.z, 1, 0, tag)
}

function setFade(inst: CharacterInstanceUniforms, g: Gender, value: number, dt: number): void {
  const v = value <= 0.001 ? 0 : value >= 0.999 ? 1 : value
  const prev = transformFx.fade[g]
  transformFx.fadeRate[g] = dt > 0 ? (v - prev) / dt : 0
  transformFx.fade[g] = v
  inst.uChFade.value = v
}

export function updateTransformation(dt: number, time: number, instances: Record<Gender, CharacterInstanceUniforms>): void {
  nowTime = time
  const want = gardenStore.getState().character
  sw ??= createSwitchState(want)

  // ---- 1. character switch -------------------------------------------------------
  const mode = Math.min(1, Math.max(0, worldState.blend))
  instances.male.uChFadeMode.value = mode
  instances.female.uChFadeMode.value = mode
  transformFx.mode = mode

  const pin = startup.charFade
  if (pin !== undefined) {
    sw.current = want
    sw.target = want
    sw.s = 0
    sw.active = false
    setFade(instances[want], want, pin, dt)
    setFade(instances[otherGender(want)], otherGender(want), 0, dt)
    characterState.gender = want
    characterState.switching = pin < 0.999
    characterState.switchT = pin
    transformFx.pinnedFade = pin < 0.999
    transformFx.leaving = pin < 0.999 ? want : ''
    transformFx.arriving = ''
  } else {
    const wasActive = sw.active
    stepSwitch(sw, want, dt, (type, tag) => {
      if (type === 'switchStart') transformFx.switchAge = 0
      emitSwitch(type, tag)
    })
    for (const g of ['male', 'female'] as const) setFade(instances[g], g, switchFade(sw, g), dt)
    characterState.gender = controlGender(sw)
    characterState.switching = sw.active
    characterState.switchT = switchProgress(sw)
    transformFx.pinnedFade = false
    if (sw.active) {
      const toOther = sw.target !== sw.current
      transformFx.leaving = toOther ? sw.current : otherGender(sw.current)
      transformFx.arriving = toOther ? otherGender(sw.current) : sw.current
    } else {
      transformFx.leaving = ''
      transformFx.arriving = ''
    }
    if (wasActive || sw.active) transformFx.switchAge += Math.max(0, dt)
  }
  transformFx.switching = characterState.switching

  // ---- 2. dimensional transformation ---------------------------------------------
  const form = startup.charForm
  const tc = form !== undefined ? form * CORRUPT_DURATION : worldCorruptionTime(worldState.from, worldState.t)
  const c = evaluateCorruption(tc, time, transformFx.corruption)

  if (initialized && Math.abs(tc - prevTc) > 1e-6) transformFx.trend = tc > prevTc ? 1 : -1
  else if (form !== undefined) transformFx.trend = form > 0 ? 1 : 0
  else if (!worldState.transitioning) transformFx.trend = 0
  else if (worldState.pinned !== null) transformFx.trend = worldState.from === 'garden' ? 1 : -1

  const lin = stageLevelIn(tc)
  const lout = stageLevelOut(tc)
  if (initialized) {
    const p = characterState.position
    for (let k = prevIn + 1; k <= lin; k++) characterEvents.emit('corruptStage', time, p.x, p.y, p.z, k, 0, 'in')
    for (let k = prevOut; k > lout; k--) characterEvents.emit('corruptStage', time, p.x, p.y, p.z, k, 0, 'out')
    if (prevTc < AWAKEN_AT && tc >= AWAKEN_AT) {
      const h = characterState.chest.lengthSq() > 0 ? characterState.chest : p
      characterEvents.emit('awaken', time, h.x, h.y, h.z, 1, 0, '')
    }
  }
  prevIn = lin
  prevOut = lout
  prevTc = tc
  initialized = true

  const u = characterUniforms
  u.uChCorrupt.value = c.corrupt
  u.uChSpread.value = c.spread
  u.uChHair.value = c.hair
  u.uChGrow.value = c.grow
  u.uChArmor.value = c.armor
  u.uChEyes.value = c.eyes
  u.uChSparkle.value = c.sparkle
  u.uChCracks.value = c.cracks
  u.uChEnergy.value = c.energy
  u.uChPendant.value = c.pendant
  u.uChPulse.value = c.pulse
  characterState.corrupt = c.progress

  // ---- rim light ----------------------------------------------------------------
  const env = environmentState
  const blend = mode
  const day = Math.min(1, Math.max(0, env.dayFactor))
  // garden: the key light (sun by day, moon by night), cooled; soft at night, faint by day
  _garden.copy(sharedUniforms.uKeyLightColor.value).multiply(COOL_TINT).multiplyScalar(0.42 * (1 - day) + 0.035 * day)
  const lum = (_garden.r + _garden.g + _garden.b) / 3
  if (lum > 0.3) _garden.multiplyScalar(0.3 / lum)
  // Inverted World: the blood moon's crimson light, strongest once the eyes have ignited
  _inv.copy(env.bloodMoonLight).multiplyScalar(0.5 + 0.9 * c.rim)
  _inv.r += CRIMSON_FLOOR.r * c.rim * blend
  _inv.g += CRIMSON_FLOOR.g * c.rim * blend
  _inv.b += CRIMSON_FLOOR.b * c.rim * blend
  u.uChRimColor.value.copy(_garden).multiplyScalar(1 - blend).add(_inv)
  _dir.copy(env.keyLightDirection).multiplyScalar(1 - blend).addScaledVector(env.bloodMoonDirection, blend)
  if (_dir.lengthSq() < 1e-6) _dir.set(0, 1, 0)
  u.uChRimDir.value.copy(_dir.normalize())
}

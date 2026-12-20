import { describe, expect, it } from 'vitest'
import { characterUniforms } from '../../src/systems/character/characterUniforms'
import {
  CORRUPT_DURATION,
  FALLEN_CRACKS,
  FALLEN_PENDANT,
  SPREAD_ALL,
  createCorruptionValues,
  evaluateCorruption,
  stageLevelIn,
  stageLevelOut,
  worldCorruptionTime,
} from '../../src/systems/character/transform/corruption'
import {
  SWITCH_DURATION,
  controlGender,
  createSwitchState,
  stepSwitch,
  switchFade,
  type SwitchEventType,
} from '../../src/systems/character/transform/switchTimeline'
import type { Gender } from '../../src/systems/character/characterState'

const DT = 1 / 60
const UNIFORM_KEYS = [
  ['corrupt', 'uChCorrupt'],
  ['spread', 'uChSpread'],
  ['hair', 'uChHair'],
  ['grow', 'uChGrow'],
  ['armor', 'uChArmor'],
  ['eyes', 'uChEyes'],
  ['sparkle', 'uChSparkle'],
  ['cracks', 'uChCracks'],
  ['energy', 'uChEnergy'],
  ['pendant', 'uChPendant'],
  ['pulse', 'uChPulse'],
] as const

describe('corruption timeline', () => {
  it('settled garden equals the initial uniform values exactly (any time)', () => {
    for (const time of [0, 3.3, 1234.5]) {
      const v = evaluateCorruption(0, time, createCorruptionValues())
      for (const [k, u] of UNIFORM_KEYS) expect(v[k]).toBe(characterUniforms[u].value)
    }
  })

  it('settled fallen state: all 1, spread 2.8, sparkle 0, pendant fallen glow, no pulse', () => {
    const v = evaluateCorruption(CORRUPT_DURATION, 17.2, createCorruptionValues())
    for (const k of ['corrupt', 'hair', 'grow', 'armor', 'eyes', 'energy'] as const) expect(v[k]).toBeCloseTo(1, 6)
    expect(v.cracks).toBeCloseTo(FALLEN_CRACKS, 6)
    expect(v.spread).toBeCloseTo(SPREAD_ALL, 6)
    expect(v.sparkle).toBeCloseTo(0, 6)
    expect(v.pendant).toBeCloseTo(FALLEN_PENDANT, 6)
    expect(v.pulse).toBe(0)
    expect(v.progress).toBe(1)
  })

  it('stages happen in order: sparkle dips first, then the spread, armour, eyes; pulse peaks at awakening', () => {
    const at = (t: number) => evaluateCorruption(t, 0, createCorruptionValues())
    expect(at(2.0).sparkle).toBeLessThan(0.1)
    // the front is still inside the blade (tip -1.0 .. hand 0)
    expect(at(2.0).spread).toBeLessThan(-0.5)
    expect(at(3.0).spread).toBeGreaterThan(0)
    expect(at(3.0).armor).toBe(0)
    expect(at(4.5).spread).toBeCloseTo(SPREAD_ALL, 3)
    expect(at(5.0).armor).toBeGreaterThan(0.3)
    expect(at(5.0).eyes).toBe(0)
    expect(at(6.0).pulse).toBeCloseTo(1, 3)
    expect(at(6.3).eyes).toBe(1)
    // monotonic spread / hair / armour
    let prev = at(0)
    for (let t = 0.05; t <= CORRUPT_DURATION; t += 0.05) {
      const v = at(t)
      expect(v.spread).toBeGreaterThanOrEqual(prev.spread - 1e-9)
      expect(v.hair).toBeGreaterThanOrEqual(prev.hair - 1e-9)
      expect(v.armor).toBeGreaterThanOrEqual(prev.armor - 1e-9)
      prev = { ...v }
    }
  })

  it('follows the world in both directions (return = reverse, continuous at the settle)', () => {
    expect(worldCorruptionTime('garden', 0)).toBe(0)
    expect(worldCorruptionTime('garden', 4)).toBe(4)
    expect(worldCorruptionTime('inverted', 0)).toBe(CORRUPT_DURATION)
    expect(worldCorruptionTime('inverted', 1.6)).toBeCloseTo(6.0, 9)
    // end of the forward transition (t -> 7.6, then settled from = inverted, t = 0)
    expect(worldCorruptionTime('garden', CORRUPT_DURATION)).toBe(worldCorruptionTime('inverted', 0))
  })

  it('stage levels for the corruptStage events', () => {
    expect(stageLevelIn(0)).toBe(0)
    expect(stageLevelIn(0.5)).toBe(1)
    expect(stageLevelIn(2)).toBe(2)
    expect(stageLevelIn(4)).toBe(3)
    expect(stageLevelIn(7)).toBe(4)
    expect(stageLevelOut(CORRUPT_DURATION)).toBe(4)
    expect(stageLevelOut(7)).toBe(3)
    expect(stageLevelOut(0)).toBe(0)
  })
})

describe('character switch', () => {
  function run(st: ReturnType<typeof createSwitchState>, target: Gender, seconds: number, log: [SwitchEventType, Gender][] = []) {
    let minMax = 1
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      stepSwitch(st, target, DT, (type, tag) => log.push([type, tag]))
      minMax = Math.min(minMax, Math.max(switchFade(st, 'male'), switchFade(st, 'female')))
    }
    return minMax
  }

  it('switches in ~2 s with overlapping fades, swap at the midpoint, start/swap/end events', () => {
    const st = createSwitchState('male')
    const log: [SwitchEventType, Gender][] = []
    expect(switchFade(st, 'male')).toBe(1)
    expect(switchFade(st, 'female')).toBe(0)
    run(st, 'female', SWITCH_DURATION * 0.45, log)
    expect(controlGender(st)).toBe('male')
    expect(switchFade(st, 'female')).toBeGreaterThan(0)
    expect(switchFade(st, 'male')).toBeGreaterThan(0)
    const minMax = run(st, 'female', SWITCH_DURATION * 0.6, log)
    expect(st.active).toBe(false)
    expect(controlGender(st)).toBe('female')
    expect(switchFade(st, 'female')).toBe(1)
    expect(switchFade(st, 'male')).toBe(0)
    expect(minMax).toBeGreaterThan(0.2)
    expect(log.map((e) => e[0])).toEqual(['switchStart', 'switchSwap', 'switchEnd'])
    expect(log[0][1]).toBe('female')
  })

  it('rapid presses reverse smoothly and never stick', () => {
    const st = createSwitchState('male')
    let target: Gender = 'male'
    let prevM = 1
    let prevF = 0
    for (let i = 0; i < 600; i++) {
      if (i % 37 === 0) target = target === 'male' ? 'female' : 'male'
      stepSwitch(st, target, DT)
      const m = switchFade(st, 'male')
      const f = switchFade(st, 'female')
      expect(Math.abs(m - prevM)).toBeLessThan(0.05)
      expect(Math.abs(f - prevF)).toBeLessThan(0.05)
      expect(Math.max(m, f)).toBeGreaterThan(0.2)
      prevM = m
      prevF = f
    }
    // settles on the last request
    run(st, target, 3)
    expect(st.active).toBe(false)
    expect(controlGender(st)).toBe(target)
    expect(switchFade(st, target)).toBe(1)
  })
})

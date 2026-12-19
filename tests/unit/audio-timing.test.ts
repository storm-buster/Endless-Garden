import { describe, expect, it } from 'vitest'
import {
  LOOKAHEAD,
  MAX_LATE,
  MIN_LEAD,
  MUSIC_MUFFLED_HZ,
  MUSIC_OPEN_HZ,
  PAD_BREATH,
  createGardenWorldMix,
  eventStart,
  fadeInGain,
  fadeOutGain,
  gardenWorldMix,
  isDue,
  padBreath,
} from '../../src/systems/audio/garden/timing'
import { envelope, motifDensity, pentatonicShift, planPhrase } from '../../src/systems/audio/garden/musicBox'
import { GARDEN_MOTIF } from '../../src/systems/audio/motif'
import { createWorldState, evaluateTransition, TRANSITION } from '../../src/systems/world/worldState'
import { mulberry32 } from '../../src/utils/math'

describe('audio-clock scheduling', () => {
  it('plans at least 0.4 s ahead and never starts an event in the past', () => {
    expect(LOOKAHEAD).toBeGreaterThanOrEqual(0.4)
    const now = 100
    expect(isDue(now + LOOKAHEAD - 0.01, now)).toBe(true)
    expect(isDue(now + LOOKAHEAD + 0.01, now)).toBe(false)
    // on time: unchanged
    expect(eventStart(now + 0.3, now)).toBe(now + 0.3)
    // too close / slightly late (main-thread stall): moved to now + MIN_LEAD, intact
    expect(eventStart(now + 0.001, now)).toBeCloseTo(now + MIN_LEAD, 9)
    expect(eventStart(now - 0.1, now)).toBeCloseTo(now + MIN_LEAD, 9)
    // very late: dropped instead of crammed in
    expect(eventStart(now - MAX_LATE - 0.01, now)).toBe(-1)
    for (let at = now - 2; at < now + 2; at += 0.01) {
      const s = eventStart(at, now)
      if (s >= 0) expect(s).toBeGreaterThanOrEqual(now + MIN_LEAD - 1e-9)
    }
  })
})

describe('crossfades', () => {
  it('follow the equal-power law', () => {
    for (let x = 0; x <= 1.0001; x += 0.01) {
      const a = fadeOutGain(x)
      const b = fadeInGain(x)
      expect(a * a + b * b).toBeCloseTo(1, 9)
    }
    expect(fadeOutGain(0)).toBe(1)
    expect(fadeOutGain(1)).toBeCloseTo(0, 9)
    expect(fadeInGain(0.5)).toBeCloseTo(Math.SQRT1_2, 9)
  })

  it('attenuate only the garden side, continuously, entering and returning', () => {
    const wm = createGardenWorldMix()
    gardenWorldMix(0, 0, wm)
    expect(wm).toMatchObject({ nature: 1, music: 1, musicCutoff: MUSIC_OPEN_HZ, spawn: true, idle: false })
    gardenWorldMix(1, 0, wm)
    expect(wm.nature).toBe(0)
    expect(wm.music).toBeCloseTo(0, 9)
    expect(wm.idle).toBe(true)
    gardenWorldMix(0, 1, wm)
    expect(wm.musicCutoff).toBeCloseTo(MUSIC_MUFFLED_HZ, 6)

    for (const from of ['garden', 'inverted'] as const) {
      const s = createWorldState(from)
      let prev = { nature: from === 'garden' ? 1 : 0, music: from === 'garden' ? 1 : 0 }
      let worst = 0
      let spawnLostAt = -1
      for (let t = 0; t <= TRANSITION.duration; t += 0.01) {
        evaluateTransition(from, t, false, s)
        gardenWorldMix(s.blend, s.hush, wm)
        worst = Math.max(worst, Math.abs(wm.nature - prev.nature), Math.abs(wm.music - prev.music))
        if (from === 'garden' && !wm.spawn && spawnLostAt < 0) spawnLostAt = t
        prev = { nature: wm.nature, music: wm.music }
      }
      expect(worst, from).toBeLessThan(0.02) // per 10 ms: no steps
      if (from === 'garden') {
        // birds stop spawning first: early in the hush, long before the blend starts
        expect(spawnLostAt).toBeGreaterThan(0)
        expect(spawnLostAt).toBeLessThan(TRANSITION.blend[0])
        expect(prev.nature).toBeLessThan(1e-3)
      } else {
        expect(prev.nature).toBeCloseTo(1, 3) // waking up: nature fully back
        expect(prev.music).toBeCloseTo(1, 3)
      }
    }
  })
})

describe('night pad breathing', () => {
  it('is continuous, bounded and never dips all partials together', () => {
    let worstStep = 0
    let minPow = Infinity
    let maxPow = 0
    let newDrop = 0
    const recent: number[] = []
    const prev = [0, 1, 2].map((i) => padBreath(i, 0))
    for (let t = 0.05; t < 1200; t += 0.05) {
      let pow = 0
      for (let i = 0; i < PAD_BREATH.length; i++) {
        const g = padBreath(i, t)
        expect(g).toBeGreaterThan(0.4)
        expect(g).toBeLessThan(1)
        worstStep = Math.max(worstStep, Math.abs(g - prev[i]))
        prev[i] = g
        pow += g * g
      }
      minPow = Math.min(minPow, pow)
      maxPow = Math.max(maxPow, pow)
      recent.push(pow)
      if (recent.length > 100) recent.shift()
      newDrop = Math.max(newDrop, 10 * Math.log10(Math.max(...recent) / pow))
    }
    expect(newDrop).toBeLessThan(1.5)
    // per 50 ms the gain moves by < 0.3 % (phase 1: random jumps every 5 s, tc 3.5 s)
    expect(worstStep).toBeLessThan(0.003)
    // the summed pad power stays within about ±1.8 dB (slow breathing, never a dip)
    const rangeDb = 10 * Math.log10(maxPow / minPow)
    expect(rangeDb).toBeLessThan(3.6)

    // phase-1 model for the report: every 5 s each partial glided (tc 3.5 s) to 0.45 + 0.55·rng
    const rng = mulberry32(20250)
    const g = [0.6, 0.6, 0.6]
    const target = [0.6, 0.6, 0.6]
    let oldMin = Infinity
    let oldMax = 0
    let oldStep = 0
    let worstDrop = 0
    const window: number[] = []
    for (let k = 0; k < 24000; k++) {
      if (k % 100 === 0) for (let i = 0; i < 3; i++) target[i] = 0.45 + 0.55 * rng()
      let pow = 0
      for (let i = 0; i < 3; i++) {
        const step = (target[i] - g[i]) * (1 - Math.exp(-0.05 / 3.5))
        oldStep = Math.max(oldStep, Math.abs(step))
        g[i] += step
        pow += g[i] * g[i]
      }
      oldMin = Math.min(oldMin, pow)
      oldMax = Math.max(oldMax, pow)
      window.push(pow)
      if (window.length > 100) window.shift()
      worstDrop = Math.max(worstDrop, 10 * Math.log10(Math.max(...window) / pow))
    }
    const oldRange = 10 * Math.log10(oldMax / oldMin)
    console.log(
      `[pad] new: range ${rangeDb.toFixed(2)} dB, step/50ms ${worstStep.toFixed(4)}, worst 5 s drop ${newDrop.toFixed(2)} dB | phase 1: range ${oldRange.toFixed(2)} dB, ` +
        `step/50ms ${oldStep.toFixed(4)}, worst 5 s drop ${worstDrop.toFixed(2)} dB`,
    )
    expect(oldRange).toBeGreaterThan(rangeDb)
  })
})

describe('garden motif (music box)', () => {
  const PENTA = new Set([7, 9, 11, 2, 4])
  it('stays in G-major pentatonic and varies gently', () => {
    const rng = mulberry32(77)
    const lengths = new Set<number>()
    const firsts = new Set<number>()
    for (let k = 0; k < 200; k++) {
      const p = planPhrase(rng)
      expect(p.length).toBeGreaterThanOrEqual(3)
      expect(p.length).toBeLessThanOrEqual(GARDEN_MOTIF.length)
      lengths.add(p.length)
      firsts.add(Math.round(p[0].hz))
      for (let i = 0; i < p.length; i++) {
        const midi = Math.round(69 + 12 * Math.log2(p[i].hz / 440))
        expect(PENTA.has(((midi % 12) + 12) % 12)).toBe(true)
        expect(p[i].vel).toBeGreaterThan(0)
        expect(p[i].vel).toBeLessThanOrEqual(1)
        if (i > 0) expect(p[i].t).toBeGreaterThan(p[i - 1].t)
      }
    }
    expect(lengths.size).toBeGreaterThan(2) // partial phrases
    expect(firsts.size).toBeGreaterThan(3) // transpositions
    expect(pentatonicShift(67, 1)).toBe(69)
    expect(pentatonicShift(64, 1)).toBe(67)
    expect(pentatonicShift(62, -1)).toBe(59)
  })

  it('has click-free envelopes and plays mostly from golden hour to night', () => {
    const e = envelope(0.03, 2)
    expect(e[0]).toBe(0)
    expect(e[e.length - 1]).toBe(0)
    expect(Math.max(...e)).toBeLessThanOrEqual(0.03)
    const zero = { dawn: 0, morning: 0, afternoon: 0, golden: 0, sunset: 0, twilight: 0, night: 0 }
    expect(motifDensity({ ...zero, night: 1 })).toBeGreaterThan(0.7)
    expect(motifDensity({ ...zero, twilight: 1 })).toBeGreaterThan(0.9)
    expect(motifDensity({ ...zero, afternoon: 1 })).toBeLessThan(0.1)
  })
})

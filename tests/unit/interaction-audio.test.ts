import { describe, expect, it } from 'vitest'
import { computeEnvironment, createEnvironmentState } from '../../src/systems/lighting/environment'
import { computeMix, createMixTargets, volumeToGain, type MixInput, type MixTargets } from '../../src/systems/audio/mix'
import { createSpatial, spatialize } from '../../src/systems/audio/spatial'
import {
  amplitudeCurve,
  createSinger,
  frequencyCurve,
  pickSpecies,
  songDuration,
  songFor,
  speciesWeights,
  type Species,
} from '../../src/systems/audio/birds'
import {
  brownNoise,
  cricketChorus,
  impulseResponse,
  insectShimmer,
  peak,
  pinkNoise,
  renderChirp,
  rms,
  rustleTexture,
  seamlessLoop,
} from '../../src/systems/audio/dsp'
import { mulberry32 } from '../../src/utils/math'

const SR = 22050

function mixAt(hour: number, extra: Partial<MixInput> = {}): MixTargets {
  const env = computeEnvironment(hour, createEnvironmentState())
  return computeMix(
    { phases: env.phases, windStrength: 0.45, windGust: 0.2, windWave: 0.5, speed: 0, onFoot: 1, altitude: 1.55, ...extra },
    createMixTargets(),
  )
}

const KEYS: (keyof MixTargets)[] = ['windBody', 'windAir', 'rustle', 'birds', 'insects', 'crickets', 'cricketsNear', 'nightPad', 'owl']

describe('soundscape mix', () => {
  it('crossfades smoothly through the whole day (no sudden layer changes)', () => {
    let prev = mixAt(0)
    let worst = 0
    let at = 0
    for (let minute = 1; minute <= 24 * 60; minute++) {
      const cur = mixAt(minute / 60)
      for (const k of KEYS) {
        const d = Math.abs(cur[k] - prev[k])
        if (d > worst) {
          worst = d
          at = minute
        }
      }
      prev = cur
    }
    expect(worst, `worst jump at minute ${at}`).toBeLessThan(0.05)
  })

  it('matches the soundscape design at key moments', () => {
    const morning = mixAt(9)
    expect(morning.birds).toBeGreaterThan(0.6)
    expect(morning.crickets).toBe(0)
    expect(morning.owl).toBe(0)

    const sunset = mixAt(18.8)
    expect(sunset.birds).toBeLessThan(morning.birds)
    expect(sunset.birds).toBeGreaterThan(0.1)
    expect(sunset.insects).toBeGreaterThan(0.3)
    expect(sunset.birdsEvening).toBeGreaterThan(0.6)

    const night = mixAt(23.5)
    expect(night.birds).toBeLessThan(0.02)
    expect(night.crickets).toBeGreaterThan(0.9)
    expect(night.cricketsNear).toBeGreaterThan(0.9)
    expect(night.nightPad).toBeGreaterThan(0.9)
    expect(night.owl).toBeGreaterThan(0.9)
    expect(night.windBody).toBeLessThan(morning.windBody) // calmer nights
  })

  it('couples wind and rustle to gusts, and footsteps to walking', () => {
    const calm = mixAt(13, { windGust: 0 })
    const gusty = mixAt(13, { windGust: 1, windWave: 1 })
    expect(gusty.windAir).toBeGreaterThan(calm.windAir * 1.8)
    expect(gusty.rustle).toBeGreaterThan(calm.rustle * 2)
    expect(gusty.windAirFreq).toBeGreaterThan(calm.windAirFreq + 500)
    expect(mixAt(13, { speed: 0 }).steps).toBe(0)
    expect(mixAt(13, { speed: 2.2 }).steps).toBeGreaterThan(0.6)
    expect(mixAt(13, { speed: 2.2, onFoot: 0 }).steps).toBe(0)
    // high above the meadow the grass is quieter
    expect(mixAt(13, { altitude: 7 }).rustle).toBeLessThan(mixAt(13).rustle * 0.5)
  })

  it('maps the volume slider perceptually', () => {
    expect(volumeToGain(0)).toBe(0)
    expect(volumeToGain(1)).toBeCloseTo(1, 6)
    expect(volumeToGain(0.5)).toBeLessThan(0.25)
    for (let v = 0.05; v <= 1; v += 0.05) expect(volumeToGain(v)).toBeGreaterThan(volumeToGain(v - 0.05))
  })
})

describe('spatial audio', () => {
  it('pans by the listener yaw and attenuates with distance', () => {
    const s = createSpatial()
    // listener faces north (-Z); a source to the east (+X) is on the right
    spatialize(0, 0, 0, 30, 0, 12, s)
    expect(s.pan).toBeGreaterThan(0.8)
    // facing west (yaw +90°), the same eastern source is behind → centred
    spatialize(0, 0, Math.PI / 2, 30, 0, 12, s)
    expect(Math.abs(s.pan)).toBeLessThan(0.05)
    const near = { ...spatialize(0, 0, 0, 0, -10, 12, s) }
    const far = { ...spatialize(0, 0, 0, 0, -120, 12, s) }
    expect(far.gain).toBeLessThan(near.gain * 0.2)
    expect(far.cutoff).toBeLessThan(near.cutoff)
    expect(far.wet).toBeGreaterThan(near.wet)
  })
})

describe('bird songs', () => {
  const species: Species[] = ['blackbird', 'robin', 'chaffinch', 'sparrow', 'warbler', 'dove', 'lark', 'owl']

  it('produce plausible, varied phrases for every species', () => {
    const rng = mulberry32(7)
    for (const sp of species) {
      const singer = createSinger(sp, rng)
      const a = songFor(singer, rng)
      const b = songFor(singer, rng)
      expect(a.length, sp).toBeGreaterThan(0)
      const dur = songDuration(a)
      expect(dur, sp).toBeGreaterThan(0.1)
      expect(dur, sp).toBeLessThan(sp === 'lark' ? 12 : 9)
      for (const n of a) {
        expect(n.dur).toBeGreaterThan(0.01)
        expect(n.t).toBeGreaterThanOrEqual(0)
        const lo = sp === 'owl' || sp === 'dove' ? 300 : 1200
        expect(Math.min(n.f0, n.f1), sp).toBeGreaterThan(lo)
        expect(Math.max(n.f0, n.f1), sp).toBeLessThan(9000)
        expect(n.amp).toBeLessThanOrEqual(1)
      }
      // individuals repeat their song type with small variations, not identical copies
      if (sp !== 'dove' && sp !== 'owl') expect(JSON.stringify(a)).not.toBe(JSON.stringify(b))
    }
  })

  it('builds click-free envelopes and bounded frequency curves', () => {
    const rng = mulberry32(3)
    const song = songFor(createSinger('robin', rng), rng)
    for (const n of song) {
      const amp = amplitudeCurve(n, 32)
      expect(amp[0]).toBe(0)
      expect(amp[31]).toBe(0)
      expect(Math.max(...amp)).toBeLessThanOrEqual(n.amp + 1e-6)
      const f = frequencyCurve(n, 32)
      for (const v of f) {
        expect(v).toBeGreaterThanOrEqual(40)
        expect(v).toBeLessThanOrEqual(16000)
      }
    }
  })

  it('favours dusk singers in the evening', () => {
    const rng = mulberry32(11)
    const count = (share: number) => {
      const w = speciesWeights(share, 0)
      let dusk = 0
      for (let i = 0; i < 2000; i++) {
        const s = pickSpecies(w, rng)
        if (s === 'blackbird' || s === 'robin') dusk++
      }
      return dusk / 2000
    }
    expect(count(1)).toBeGreaterThan(0.75)
    expect(count(0)).toBeLessThan(0.25)
  })
})

describe('dsp generators', () => {
  it('makes bounded noise beds with the expected spectra tilt', () => {
    const rng = mulberry32(1)
    const pink = pinkNoise(new Float32Array(SR), rng)
    const brown = brownNoise(new Float32Array(SR), rng)
    expect(peak(pink)).toBeLessThan(1.2)
    expect(peak(brown)).toBeLessThan(1.5)
    // brown noise changes much more slowly than pink: smaller sample-to-sample deltas
    const roughness = (b: Float32Array) => {
      let s = 0
      for (let i = 1; i < b.length; i++) s += Math.abs(b[i] - b[i - 1])
      return s / b.length / (rms(b) || 1)
    }
    expect(roughness(brown)).toBeLessThan(roughness(pink) * 0.5)
  })

  it('loops seamlessly', () => {
    const rng = mulberry32(2)
    const loop = seamlessLoop(SR, 2000, (b) => brownNoise(b, rng))
    const seam = Math.abs(loop[0] - loop[loop.length - 1])
    let typical = 0
    for (let i = 1; i < loop.length; i++) typical = Math.max(typical, Math.abs(loop[i] - loop[i - 1]))
    expect(seam).toBeLessThanOrEqual(typical)
  })

  it('generates a decaying stereo impulse response', () => {
    const [l, r] = impulseResponse(SR, 2, 2.2, mulberry32(4))
    expect(peak(l)).toBeLessThanOrEqual(1)
    const early = rms(l, Math.floor(SR * 0.05), Math.floor(SR * 0.3))
    const late = rms(l, Math.floor(SR * 1.5), Math.floor(SR * 2))
    expect(late).toBeLessThan(early * 0.1)
    let diff = 0
    for (let i = 0; i < l.length; i++) diff += Math.abs(l[i] - r[i])
    expect(diff).toBeGreaterThan(0) // decorrelated channels
  })

  it('renders cricket chirps, chorus, insects and rustle without NaNs', () => {
    const rng = mulberry32(5)
    const chirp = renderChirp(SR, { carrier: 4500, pulses: 4, pulse: 0.016, gap: 0.012, drop: 0.03, harmonic: 0.1 })
    expect(chirp.length / SR).toBeGreaterThan(0.08)
    expect(chirp.length / SR).toBeLessThan(0.15)
    expect(peak(chirp)).toBeCloseTo(0.95, 2)
    const [cl, cr] = cricketChorus(SR, 3, 6, rng)
    const [il, ir] = insectShimmer(SR, 3, 2, rng)
    const rus = rustleTexture(SR, 2, rng)
    for (const b of [cl, cr, il, ir, rus]) {
      expect(b.every(Number.isFinite)).toBe(true)
      expect(peak(b)).toBeLessThanOrEqual(0.95)
      expect(rms(b)).toBeGreaterThan(0.005)
    }
  })
})
